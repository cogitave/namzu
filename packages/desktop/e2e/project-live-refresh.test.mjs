import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, dispose, expect, launch, openProject, picture } from "./harness.mjs";

const T = 30000;

async function preview(page) {
	const pane = page.locator('[data-pane="files"]');
	if (!(await pane.isVisible())) await page.locator('[data-pane-button="files"]').click();
	const file = pane.locator(".file-source");
	const tab = pane.getByRole("tab", { name: "a.txt", exact: true });
	const row = pane.locator('.file-tree-row[title="a.txt"]');
	await tab.or(row).first().click();
	return file;
}

function commitBaseline(project) {
	const git = (...args) => execFileSync("git", args, { cwd: project });
	git("init", "-b", "main");
	git("add", "a.txt");
	git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "Baseline");
}

test("external edits refresh the open preview, tree marks and review in its own project", { timeout: 120000 }, async () => {
	const w = await createWorld({ files: { "a.txt": "original preview\n" } });
	let failed = true;
	try {
		commitBaseline(w.project);
		await launch(w);
		await openProject(w);
		const activeTab = w.page.locator('.conversation-tab[data-active="true"]');
		const firstId = await activeTab.getAttribute("data-tab-id");
		const file = await preview(w.page);
		await expect(file.getByText("original preview")).toBeVisible({ timeout: T });
		await w.page.getByRole("button", { name: "Show file tree" }).click();
		await w.page.locator('[data-pane-button="changes"]').click();
		const changes = w.page.locator('[data-pane="changes"]');
		const changedFile = changes.getByRole("region", { name: "Changes to a.txt" });
		const screenshotDir = process.env.NAMZU_PROJECT_REFRESH_SHOTS ?? w.shots;
		await picture(w.page, { path: join(screenshotDir, "before.png") });

		const source = join(w.project, "a.txt");
		const temporary = join(w.project, "a.tmp");
		writeFileSync(temporary, "external save\n");
		renameSync(temporary, source);
		await expect(file.getByText("external save")).toBeVisible({ timeout: T });
		await expect(changedFile.getByText("external save")).toBeVisible({ timeout: T });
		await expect(w.page.locator('.file-tree-row[title="a.txt"]').getByLabel("Modified")).toBeVisible();
		await picture(w.page, { path: join(screenshotDir, "after.png") });

		writeFileSync(source, "second external save\n");
		await expect(changedFile.getByText("second external save")).toBeVisible({ timeout: T });

		const other = join(w.root, "other");
		mkdirSync(other);
		writeFileSync(join(other, "namzu.config.json"), '{"sandbox":{"enabled":false}}');
		writeFileSync(join(other, "a.txt"), "other project preview\n");
		await w.app.evaluate((_electron, folder) => {
			globalThis.__e2eDialog.open = [folder];
		}, other);
		await openProject(w);
		const secondId = await activeTab.getAttribute("data-tab-id");
		const otherFile = await preview(w.page);
		await expect(otherFile.getByText("other project preview")).toBeVisible({ timeout: T });

		const tab = (id) => w.page.locator(`.conversation-tab[data-tab-id="${id}"] .conversation-tab-label`);
		await tab(firstId).click();
		await expect(activeTab).toHaveAttribute("data-tab-id", firstId);
		await preview(w.page);
		await expect(file.getByText("second external save")).toBeVisible({ timeout: T });
		await Promise.all([
			tab(secondId).click(),
			Promise.resolve().then(() => writeFileSync(source, "late first project save\n")),
		]);
		await expect(activeTab).toHaveAttribute("data-tab-id", secondId);
		await preview(w.page);
		await expect(otherFile.getByText("other project preview")).toBeVisible({ timeout: T });
		await expect(otherFile.getByText("late first project save")).toHaveCount(0);
		failed = false;
	} finally {
		await dispose(w, { failed });
	}
});
