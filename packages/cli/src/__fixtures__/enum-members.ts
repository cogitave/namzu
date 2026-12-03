import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'

/**
 * Reads the members of a closed set of string values straight from the engine's own source, so the
 * desktop contract inventory never depends on a hand-typed copy of an engine union.
 *
 * A source is written `<file>#<Type>` or `<file>#<Type>.<path>`, or `<file>#:<property>`:
 * - `<Type>` is an interface or type alias; the members are its string literals, following
 *   references to other aliases in the same file or in a file it imports.
 * - `<path>` walks properties (`inputs[].status`); `[]` steps into an array's element.
 * - `:<property>` collects every `<property>: '<literal>'` in the file, for a value the engine
 *   writes inline without naming a type.
 * `file` is relative to the directory passed as `root`.
 */
export function enumMembers(root: string, source: string): string[] {
	const [file, symbol] = source.split('#') as [string, string]
	const path = resolve(root, file)
	const members = symbol.startsWith(':')
		? assignedLiterals(load(path), symbol.slice(1))
		: typeMembers(path, symbol)
	if (members.length === 0) throw new Error(`${source} resolves to no string members`)
	return [...new Set(members)]
}

const cache = new Map<string, ts.SourceFile>()
function load(path: string): ts.SourceFile {
	let source = cache.get(path)
	if (!source) {
		source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
		cache.set(path, source)
	}
	return source
}

function assignedLiterals(file: ts.SourceFile, property: string): string[] {
	const out: string[] = []
	const visit = (node: ts.Node) => {
		if (
			ts.isPropertyAssignment(node) &&
			(ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
			node.name.text === property
		) {
			let value: ts.Expression = node.initializer
			while (ts.isAsExpression(value) || ts.isParenthesizedExpression(value))
				value = value.expression
			if (ts.isStringLiteralLike(value)) out.push(value.text)
		}
		ts.forEachChild(node, visit)
	}
	visit(file)
	return out
}

function declaration(file: ts.SourceFile, name: string): ts.Node | undefined {
	return file.statements.find(
		(s) => (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name.text === name,
	)
}

/** The file an imported name comes from, when the name is imported by a relative specifier. */
function importedFrom(file: ts.SourceFile, name: string): string | undefined {
	for (const s of file.statements) {
		if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue
		const bindings = s.importClause?.namedBindings
		if (!bindings || !ts.isNamedImports(bindings)) continue
		for (const element of bindings.elements) {
			if ((element.propertyName ?? element.name).text !== name) continue
			const spec = s.moduleSpecifier.text
			if (!spec.startsWith('.')) return undefined
			const target = resolve(dirname(file.fileName), spec.replace(/\.js$/, '.ts'))
			return existsSync(target) ? target : resolve(target, '..', 'index.ts')
		}
	}
	return undefined
}

function typeMembers(path: string, symbol: string): string[] {
	const [name, ...steps] = symbol.split('.') as [string, ...string[]]
	const file = load(path)
	const found = declaration(file, name)
	if (!found) {
		const from = importedFrom(file, name)
		if (from) return typeMembers(from, symbol)
		throw new Error(`${name} is not declared in ${path}`)
	}
	const node = ts.isInterfaceDeclaration(found) ? found : (found as ts.TypeAliasDeclaration).type
	return literals(
		file,
		node,
		steps.flatMap((s) => s.split(/(?=\[\])/)),
	)
}

function literals(file: ts.SourceFile, node: ts.Node, steps: string[]): string[] {
	if (ts.isParenthesizedTypeNode(node)) return literals(file, node.type, steps)
	const [step, ...rest] = steps
	if (step === '[]') {
		if (!ts.isArrayTypeNode(node)) throw new Error('expected an array type')
		return literals(file, node.elementType, rest)
	}
	if (step !== undefined) {
		const members: readonly ts.TypeElement[] =
			ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node) ? node.members : []
		const name = step.replace(/\[\]$/, '')
		const property = members.find(
			(m) =>
				ts.isPropertySignature(m) &&
				(ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) &&
				m.name.text === name,
		) as ts.PropertySignature | undefined
		if (!property?.type) throw new Error(`no property ${name}`)
		return literals(file, property.type, rest)
	}
	if (ts.isLiteralTypeNode(node) && ts.isStringLiteralLike(node.literal)) return [node.literal.text]
	if (ts.isUnionTypeNode(node)) return node.types.flatMap((t) => literals(file, t, []))
	if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
		const name = node.typeName.text
		if (declaration(file, name)) return typeMembers(file.fileName, name)
		const from = importedFrom(file, name)
		if (from) return typeMembers(from, name)
	}
	throw new Error(`cannot read string members from ${ts.SyntaxKind[node.kind]} in ${file.fileName}`)
}
