import type { CompletionShell } from './completion.js'

interface CompletionNode {
	readonly words: ReadonlySet<string>
	readonly flags: ReadonlySet<string>
	readonly required: ReadonlySet<string>
}

const shQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
const fishQuote = (value: string) => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`

export function renderCompletion(
	shell: CompletionShell,
	nodes: ReadonlyMap<string, CompletionNode>,
	required: readonly string[],
): string {
	const rows = [...nodes]
		.flatMap(
			([path, { words, flags, required }]) =>
				[
					[`words:${path}`, [...words]],
					[`flags:${path}`, [...flags]],
					...(shell === 'zsh' && path ? [[`required:${path}`, [...required]] as const] : []),
				] as const,
		)
		.filter(([, values]) => values.length > 0)
	const entries = [...rows, ['required:', required] as const]
	if (shell === 'fish') {
		return `function __namzu_completion_lookup
    switch "$argv[1]"
${entries.map(([key, values]) => `        case ${fishQuote(key)}\n            printf '%s\\n' ${values.map(fishQuote).join(' ')}`).join('\n')}
    end
end

function __namzu_complete
    set -l tokens (commandline -opc)
    set -e tokens[1]
    set -l prefix (commandline -ct)
    set -l path ''
    set -l skip 0
    set -l operand 0
    for word in $tokens
        if test "$word" = --
            return
        end
        if test $skip = 1
            set skip 0
            continue
        end
        if test -z "$path"; and contains -- "$word" (__namzu_completion_lookup required:)
            set skip 1
            continue
        end
        if test -z "$path"; and string match -q -- '-*' "$word"
            continue
        end
        if test $operand = 0; and contains -- "$word" (__namzu_completion_lookup "words:$path")
            set path (string trim -- "$path $word")
        else
            set operand 1
        end
    end
    if test $skip = 1
        return
    end
    set -l words (__namzu_completion_lookup "words:$path")
    if string match -q -- '-*' "$prefix"; or test $operand = 1; or not set -q words[1]
        __namzu_completion_lookup "flags:$path"
    else
        printf '%s\\n' $words
    end
end

complete -c namzu -f -a '(__namzu_complete)'
`
	}
	if (shell === 'powershell') {
		return `Register-ArgumentCompleter -Native -CommandName namzu -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $lookup = @{
${entries.map(([key, values]) => `        ${psQuote(key)} = @(${values.map(psQuote).join(', ')})`).join('\n')}
    }
    $path = ''
    $skip = $false
    $operand = $false
    $start = $cursorPosition - $wordToComplete.Length
    foreach ($element in ($commandAst.CommandElements | Select-Object -Skip 1)) {
        if ($element.Extent.StartOffset -ge $start) { break }
        $word = $element.Extent.Text
        if ($word -ceq '--') { return }
        if ($skip) {
            $skip = $false
            continue
        }
        if (!$path -and $lookup['required:'] -ccontains $word) {
            $skip = $true
            continue
        }
        if (!$path -and $word.StartsWith('-')) { continue }
        if (!$operand -and $lookup["words:$path"] -ccontains $word) {
            $path = "$path $word".Trim()
        } else {
            $operand = $true
        }
    }
    if ($skip) { return }
    $candidates = $lookup["words:$path"]
    if ($wordToComplete -like '-*' -or $operand -or !$candidates) {
        $candidates = $lookup["flags:$path"]
    }
    foreach ($candidate in $candidates) {
        if ($candidate.StartsWith($wordToComplete, [StringComparison]::Ordinal)) {
            [System.Management.Automation.CompletionResult]::new($candidate)
        }
    }
}
`
	}
	const bash = shell === 'bash'
	return `_namzu_completion_lookup() {
    case "$1" in
${entries.map(([key, values]) => `        ${shQuote(key)}) printf '%s' ${shQuote(values.join(' '))} ;;`).join('\n')}
    esac
}

_namzu_complete() {
    local word context='' skip=0 operand=0 children candidates
    for word in "$@"; do
${bash ? '        [[ $word == -- ]] && return\n' : ''}\
        if [[ $skip == 1 ]]; then
            skip=0
            continue
        fi
${
	bash
		? `        if [[ -z $context ]]; then
            case " $(_namzu_completion_lookup required:) " in
                *" $word "*) skip=1; continue ;;
            esac
            [[ $word == -* ]] && continue
        fi`
		: `        if [[ $word == -- ]]; then
            _files
            return
        fi
        case " $(_namzu_completion_lookup "required:$context") " in
            *" $word "*) skip=1; continue ;;
        esac
        [[ -z $context && $word == -* ]] && continue`
}
        children=$(_namzu_completion_lookup "words:$context")
        if [[ $operand == 0 && " $children " == *" $word "* && -n $word ]]; then
            context=${'$'}{context:+$context }$word
        else
            operand=1
        fi
    done
${
	bash
		? '    [[ $skip == 1 ]] && return'
		: `    if [[ $skip == 1 ]]; then
        _files
        return
    fi
    if [[ $prefix == --*=* ]]; then
        case " $(_namzu_completion_lookup "required:$context") " in
            *" \${prefix%%=*} "*)
                compset -P "\${prefix%%=*}=" && _files
                return ;;
        esac
    fi`
}
    candidates=$(_namzu_completion_lookup "words:$context")
    if [[ $prefix == -*${bash ? ' || $operand == 1 || -z $candidates' : ''} ]]; then
        candidates=$(_namzu_completion_lookup "flags:$context")
${
	bash
		? ''
		: `    elif [[ $operand == 1 || -z $candidates ]]; then
        _files
        return
`
}\
    fi
    ${bash ? 'while IFS= read -r word; do COMPREPLY+=("$word"); done < <(compgen -W "$candidates" -- "$prefix")' : 'compadd -- ${=candidates} || _files'}
}

${
	bash
		? `_namzu_complete_bash() {
    local prefix="\${COMP_WORDS[COMP_CWORD]}"
    COMPREPLY=()
    _namzu_complete "\${COMP_WORDS[@]:1:COMP_CWORD-1}"
}
complete -F _namzu_complete_bash namzu`
		: `_namzu_complete_zsh() {
    local prefix="${'$'}{words[CURRENT]}"
    if (( CURRENT > 2 )); then
        _namzu_complete "${'$'}{(@)words[2,CURRENT-1]}"
    else
        _namzu_complete
    fi
}
compdef _namzu_complete_zsh namzu`
}
`
}
