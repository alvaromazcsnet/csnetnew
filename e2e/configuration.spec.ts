import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, account = 'Alex Rivera (test)') {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up client organisations in CSnet 2.0' })).toBeVisible();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to CSnet 2.0' })).toBeVisible();
  await page.getByRole('button', { name: account }).click();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
}

async function openOrganisation(page: Page, name: string) {
  const rail = page.getByRole('complementary', { name: 'Organisations' });
  if (!(await rail.getByRole('link', { name }).isVisible())) await rail.getByRole('searchbox').fill(name.split(' ')[0]!);
  await rail.getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

test('changes a list item through review and apply, and records it', async ({ page }, info) => {
  const label = `GP (${info.project.name})`;
  await signIn(page);
  await openOrganisation(page, 'Harbourside Family Services (test)');
  await page.getByRole('link', { name: /Referral source/ }).click();

  await page.getByLabel('Label for gp').fill(label);
  const bar = page.getByRole('region', { name: 'Changes not yet saved' });
  await expect(bar).toContainText('1 change');
  await bar.getByRole('button', { name: 'Review changes' }).click();

  const review = page.getByRole('dialog', { name: 'Review changes' });
  await expect(review).toContainText('Update item');
  await expect(review.locator('ins')).toHaveText(label);
  await review.getByRole('button', { name: 'Apply 1 change' }).click();

  await expect(page.getByText('Applied 1 change')).toBeVisible();
  await expect(review).toBeHidden();
  await page.reload();
  await expect(page.getByLabel('Label for gp')).toHaveValue(label);

  await page.getByRole('link', { name: 'Changes made' }).click();
  const latest = page.locator('.timeline li').first();
  await expect(latest).toContainText('Updated item');
  await expect(latest).toContainText(`“${label}”`);
  await expect(latest).toContainText('alex.rivera@example.org in the web app');
});

test('cancelling a review saves nothing', async ({ page }) => {
  await signIn(page);
  await openOrganisation(page, 'Harbourside Family Services (test)');
  await page.getByRole('link', { name: /Referral source/ }).click();
  await page.getByLabel('Label for school').fill('Not saved');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.getByRole('dialog', { name: 'Review changes' }).getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.reload();
  await expect(page.getByLabel('Label for school')).toHaveValue('School');
});

test('creates a new list', async ({ page }, info) => {
  const name = `Housing status ${info.project.name}`;
  await signIn(page);
  await openOrganisation(page, 'Northside Youth Service (test)');
  await page.getByRole('link', { name: 'New list' }).click();
  await expect(page.getByRole('heading', { name: 'New list' })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await expect(page.getByLabel('Key', { exact: true })).not.toHaveValue('');
  await page.getByLabel('Items, one per line').fill('Renting\nOwn home\nTemporary accommodation');
  await page.getByRole('button', { name: 'Review new list' }).click();

  const review = page.getByRole('dialog', { name: 'Review changes' });
  await expect(review).toContainText('Create list');
  await expect(review).toContainText('Renting, Own home, Temporary accommodation');
  await review.getByRole('button', { name: 'Apply 1 change' }).click();

  await expect(page.getByRole('textbox', { name: 'List name' })).toHaveValue(name);
  await expect(page.getByLabel('Label for temporary_accommodation')).toHaveValue('Temporary accommodation');
});

test('copies an activity type to other organisations, showing what will happen in each', async ({ page }) => {
  await signIn(page);
  await openOrganisation(page, 'CSnet Template (test)');
  await page.getByRole('link', { name: 'Activity types' }).click();
  await page.getByRole('row', { name: /family_support/ }).getByRole('button', { name: 'Copy to other organisations' }).click();

  const copy = page.getByRole('dialog', { name: /Copy “Family Support”/ });
  await copy.getByLabel('Harbourside Family Services (test)').check();
  await copy.getByLabel('Northside Youth Service (test)').check();
  await copy.getByRole('button', { name: 'Preview copy' }).click();

  const review = page.getByRole('dialog', { name: 'Review changes' });
  // Harbourside already has it; Northside doesn't (on the first run).
  await expect(review).toContainText('Harbourside Family Services (test)');
  await expect(review).toContainText('is already the same here');
  if (await review.getByRole('button', { name: /Apply/ }).isVisible()) {
    await expect(review).toContainText('Create activity type');
    await review.getByRole('button', { name: /Apply/ }).click();
    await expect(page.getByText(/Applied/)).toBeVisible();
  } else {
    await review.getByRole('button', { name: 'Close' }).click();
  }
  await openOrganisation(page, 'Northside Youth Service (test)');
  await page.getByRole('link', { name: 'Activity types' }).click();
  await expect(page.getByRole('textbox', { name: 'Name of family_support' })).toHaveValue('Family Support');
});

test("doesn't allow changes to system lists", async ({ page }) => {
  await signIn(page);
  await openOrganisation(page, 'Harbourside Family Services (test)');
  await page.getByRole('link', { name: /Gender/ }).click();
  await expect(page.getByText("System list: can't be changed")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
});

test('signs out', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
});
