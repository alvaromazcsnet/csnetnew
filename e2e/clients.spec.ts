import { expect, test, type Page } from '@playwright/test';

/** Signs in as a made-up Harbourside member and opens the Clients tab. */
async function clients(page: Page, account: string, organisation = 'Harbourside Family Services (test)') {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: account }).click();
  const rail = page.getByRole('complementary', { name: 'Organisations' });
  await rail.getByRole('link', { name: organisation }).click();
  await expect(page.getByRole('heading', { level: 1, name: organisation })).toBeVisible();
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Clients' }).click();
}

async function openClient(page: Page, search: string, name: RegExp) {
  await page.getByRole('searchbox', { name: 'Find a client' }).fill(search);
  await page.getByRole('list', { name: 'Matching clients' }).getByRole('link', { name }).click();
}

test('finds a client and shows their details and cases', async ({ page }) => {
  await clients(page, 'Lee Okafor (test)');
  await openClient(page, 'jordan', /Jordan Example/);
  const record = page.getByRole('article');
  await expect(record.getByRole('heading', { name: /Jordan Example/ })).toBeVisible();
  await expect(record).toContainText('C-000001');
  await expect(record).toContainText('born 12 Apr 1990');
  await expect(record).toContainText('0400 000 101');
  await expect(record).toContainText('Self-referred');
  await expect(record.getByRole('listitem', { name: 'Family Support K-000001' })).toContainText('Open, opened 3 Feb 2026');
  await expect(record.getByRole('listitem', { name: 'Family Support K-000002' })).toContainText('closed 29 Aug 2025: Goals met');
});

test("hides contact details and restricted clients from people who can't see them", async ({ page }) => {
  await clients(page, 'Sam Lee (test)');
  await page.getByRole('searchbox', { name: 'Find a client' }).fill('casey');
  await expect(page.getByText('No clients match.')).toBeVisible();
  await openClient(page, 'jordan', /Jordan Example/);
  await expect(page.getByText("Your role doesn't include contact details.")).toBeVisible();
  await expect(page.getByText('0400 000 101')).toHaveCount(0);
});

test("tells people who aren't members of an organisation that they can't see its clients", async ({ page }) => {
  await clients(page, 'Alex Rivera (test)', 'Northside Youth Service (test)');
  await expect(page.getByText("You're not a member of this organisation")).toBeVisible();
});

test('adds a client after checking for duplicates, then edits them', async ({ page }, info) => {
  await clients(page, 'Lee Okafor (test)');
  await page.getByRole('link', { name: 'Add client' }).click();
  const form = page.getByRole('form', { name: 'Add client' });
  await form.getByLabel('First name').fill('Jordan');
  await form.getByLabel('Last name').fill('Example');
  await form.getByRole('button', { name: 'Add client' }).click();
  await expect(form.getByRole('alert')).toHaveText('Referral source is required.');
  await form.getByLabel('Referral source').selectOption({ label: 'School' });
  await form.getByLabel('Interpreter needed').selectOption({ label: 'Yes' });
  await form.getByRole('button', { name: 'Add client' }).click();

  const dupes = page.getByRole('region', { name: 'Is this someone already recorded?' });
  await expect(dupes.getByRole('link', { name: /Jordan Example C-000001/ })).toBeVisible();
  await dupes.getByRole('button', { name: 'Back to the form' }).click();
  await form.getByLabel('First name').fill(`Jordan ${info.project.name}`);
  await form.getByRole('button', { name: 'Add client' }).click();
  // Different first name, no date of birth: not a possible duplicate, so it's added straight away.
  await expect(page.getByText(/Client added as C-0000\d\d/)).toBeVisible();

  const record = page.getByRole('article');
  await expect(record.getByRole('heading', { name: `Jordan ${info.project.name} Example` })).toBeVisible();
  await expect(record).toContainText('Interpreter needed');
  await record.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('form', { name: 'Edit client' }).getByLabel('Preferred name (optional)').fill('JJ');
  await page.getByRole('form', { name: 'Edit client' }).getByRole('button', { name: 'Save client' }).click();
  await expect(page.getByText('Client saved')).toBeVisible();
  await expect(record.getByRole('heading', { name: /\(JJ\)/ })).toBeVisible();
});

test('opens a case from the waitlist, closes it and reopens it', async ({ page }, info) => {
  await clients(page, 'Lee Okafor (test)');
  await openClient(page, 'riley', /Riley Test/);
  const record = page.getByRole('article');
  await record.getByRole('button', { name: 'Open a case' }).click();
  const open = page.getByRole('form', { name: 'Open a case' });
  await open.getByLabel('Status').selectOption('waitlist');
  await open.getByRole('button', { name: 'Open case' }).click();
  const toast = page.getByText(/Case K-0000\d\d opened/);
  await expect(toast).toBeVisible();
  const reference = (await toast.textContent())!.match(/K-\d+/)![0];
  const row = record.getByRole('listitem', { name: `Family Support ${reference}` });
  await expect(row).toContainText('Waitlist');
  await expect(row.getByLabel(`Worker for ${reference}`)).toHaveValue(/.+/);

  await row.getByRole('button', { name: 'Start' }).click();
  await expect(row).toContainText('Open, opened');
  await row.getByRole('button', { name: 'Close' }).click();
  const close = row.getByRole('form', { name: `Close ${reference}` });
  await close.getByRole('button', { name: 'Close case' }).click();
  await expect(row.getByRole('alert')).toHaveText('Give a reason for closing.');
  await close.getByLabel('Reason').fill(`Moved away (${info.project.name})`);
  await close.getByRole('button', { name: 'Close case' }).click();
  await expect(page.getByText(`${reference} closed`)).toBeVisible();
  const closed = record.getByRole('listitem', { name: `Family Support ${reference}` });
  await expect(closed).toContainText(`Moved away (${info.project.name})`);
  await closed.getByRole('button', { name: 'Reopen' }).click();
  await expect(record.getByRole('listitem', { name: `Family Support ${reference}` })).toContainText('Open, opened');
});

test('an admin merges a duplicate record into the one to keep', async ({ page }, info) => {
  await clients(page, 'Alex Rivera (test)');
  const name = `Dupe${info.project.name}`;
  for (const first of ['Taylor', 'Taylor']) {
    await page.getByRole('link', { name: 'Add client' }).click();
    const form = page.getByRole('form', { name: 'Add client' });
    await form.getByLabel('First name').fill(first);
    await form.getByLabel('Last name').fill(name);
    await form.getByLabel('Referral source').selectOption('gp');
    await form.getByRole('button', { name: 'Add client' }).click();
    const dupes = page.getByRole('region', { name: 'Is this someone already recorded?' });
    await expect(page.getByText(/Client added as/).or(dupes)).toBeVisible();
    if (await dupes.isVisible()) await dupes.getByRole('button', { name: /add Taylor/ }).click();
    await expect(page.getByText(/Client added as/)).toBeVisible();
    await expect(page.getByText(/Client added as/)).toBeHidden({ timeout: 10_000 });
  }
  const record = page.getByRole('article');
  const duplicateRef = (await record.locator('.key').first().textContent())!;
  await record.getByRole('button', { name: 'Merge duplicate' }).click();
  const merge = page.getByRole('region', { name: `Merge ${duplicateRef} into another record` });
  await merge.getByRole('list', { name: 'Records to keep' }).getByRole('button', { name: new RegExp(`Taylor ${name}`) }).click();
  await merge.getByRole('button', { name: /Merge into C-/ }).click();
  await expect(page.getByText(`${duplicateRef} merged into`)).toBeVisible();
  await expect(page.getByRole('article')).not.toContainText(duplicateRef);

  await page.getByRole('searchbox', { name: 'Find a client' }).fill(name);
  await expect(page.getByRole('list', { name: 'Matching clients' }).getByRole('link')).toHaveCount(1);
});
