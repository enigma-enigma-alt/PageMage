import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixtures = join(process.cwd(), 'tests', 'fixtures');

async function putFile(page: Page, path: string, file: string) {
  const bytes = [...readFileSync(join(fixtures, file))];
  await page.evaluate(
    ({ path, bytes }) => {
      window.__pagemageTest!.files.set(path, new Uint8Array(bytes));
      window.__pagemageTest!.nextOpen = [path];
    },
    { path, bytes },
  );
}

async function openViaStartPage(page: Page) {
  await page.getByRole('button', { name: /Open a document/ }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__pagemageTest);
});

test('DOCX: open → edit → save → reopen', async ({ page }) => {
  const path = 'C:\\Docs\\rich.docx';
  await putFile(page, path, 'rich.docx');
  await openViaStartPage(page);
  const body = page.locator('.ProseMirror');
  await expect(body).toContainText('Quarterly Report');
  await body.getByText('Quarterly Report').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' 2026 edition');
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved rich.docx')).toBeVisible();
  // Close and reopen from the saved bytes.
  await page.getByRole('button', { name: 'Close rich.docx' }).click();
  await page.evaluate((p) => (window.__pagemageTest!.nextOpen = [p]), path);
  await openViaStartPage(page);
  await expect(page.locator('.ProseMirror')).toContainText('Quarterly Report 2026 edition');
  // Preserved content is still there after the round trip.
  await expect(page.locator('.ProseMirror')).toContainText('Merged across');
});

test('PDF: open → fill form → save → reopen', async ({ page }) => {
  const path = 'C:\\Docs\\form.pdf';
  await putFile(page, path, 'form.pdf');
  await openViaStartPage(page);
  const name = page.getByLabel('Form field name');
  await expect(name).toBeVisible();
  await name.fill('Enigma');
  await page.getByLabel('Form field agree').check();
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved form.pdf')).toBeVisible();
  await page.getByRole('button', { name: 'Close form.pdf' }).click();
  await page.evaluate((p) => (window.__pagemageTest!.nextOpen = [p]), path);
  await openViaStartPage(page);
  await expect(page.getByLabel('Form field name')).toHaveValue('Enigma');
  await expect(page.getByLabel('Form field agree')).toBeChecked();
});

test('PDF: annotate with a rectangle, undo/redo, save', async ({ page }) => {
  const path = 'C:\\Docs\\sample.pdf';
  await putFile(page, path, 'sample.pdf');
  await openViaStartPage(page);
  const pageEl = page.locator('[data-page="0"]');
  await expect(pageEl.locator('.loading')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Annotate' }).click();
  await page.getByRole('button', { name: 'Rectangle (R)' }).click();
  const box = (await pageEl.boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 400, { steps: 5 });
  await page.mouse.up();
  await expect(pageEl.locator('[data-item]')).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(pageEl.locator('[data-item]')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(pageEl.locator('[data-item]')).toHaveCount(1);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved sample.pdf')).toBeVisible();
  const size = await page.evaluate((p) => window.__pagemageTest!.files.get(p)!.length, path);
  expect(size).toBeGreaterThan(1000);
});

test('Command palette and theme switch', async ({ page }) => {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands' }).fill('theme light');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});
