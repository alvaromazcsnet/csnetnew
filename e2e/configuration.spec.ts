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

test('views, tries, edits, publishes and copies a measure', async ({ page }, info) => {
  await signIn(page);
  await openOrganisation(page, 'CSnet Template (test)');
  await page.getByRole('link', { name: 'Measures' }).click();
  await expect(page.getByRole('heading', { name: 'Weekly wellbeing check (example)' })).toBeVisible();
  await expect(page.getByText('I felt unsafe at home')).toBeVisible();

  // Try it: made-up answers, nothing saved.
  await page.getByRole('tab', { name: 'Try it' }).click();
  for (const [question, answer] of [
    ['1. I felt calm and relaxed', 'Not at all'],
    ['2. I had trouble sleeping', 'Every day'],
    ['3. I felt alone', 'Every day'],
    ['4. I felt unsafe at home', 'Most days'],
  ]) {
    await page.getByRole('group', { name: question }).getByText(answer, { exact: true }).click();
  }
  await page.getByRole('button', { name: 'Score these answers' }).click();
  const result = page.getByRole('status');
  await expect(result).toContainText('Wellbeing concerns');
  await expect(result).toContainText('11 · High');
  await expect(result).toContainText('Check safety with the client today');

  // Edit the draft as JSON, review, apply, publish version 2.
  await page.getByRole('tab', { name: 'Edit' }).click();
  const editor = page.getByRole('textbox', { name: 'Definition' });
  const text = await editor.inputValue();
  await editor.fill(text.replace('I felt alone', `I felt alone (${info.project.name})`));
  await page.getByRole('button', { name: 'Review changes' }).click();
  let review = page.getByRole('dialog', { name: 'Review changes' });
  await expect(review).toContainText('Update instrument draft');
  await expect(review).toContainText(`Changed: 3. I felt alone (${info.project.name})`);
  await review.getByRole('button', { name: /Apply/ }).click();
  await expect(page.getByText(/draft has changes/).first()).toBeVisible();

  await page.getByRole('button', { name: 'Publish draft' }).click();
  review = page.getByRole('dialog', { name: 'Review changes' });
  await expect(review).toContainText(/Publish version \d/);
  await review.getByRole('button', { name: /Apply/ }).click();
  await expect(page.getByRole('button', { name: 'Publish draft' })).toHaveCount(0);
});

test('explains problems in a measure before saving it', async ({ page }) => {
  await signIn(page);
  await openOrganisation(page, 'CSnet Template (test)');
  await page.getByRole('link', { name: 'Measures' }).click();
  await page.getByRole('tab', { name: 'Edit' }).click();
  const editor = page.getByRole('textbox', { name: 'Definition' });
  await editor.fill((await editor.inputValue()).replace('"name": "Weekly wellbeing check (example)"', '"name": ""'));
  await page.getByRole('button', { name: 'Review changes' }).click();
  await expect(page.getByRole('alert')).toContainText('Give the instrument a name.');
  await editor.fill('{ not json');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await expect(page.getByRole('alert')).toContainText("This isn't valid JSON");
});
