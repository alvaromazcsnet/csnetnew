import { expect, test, type Page } from '@playwright/test';

async function signInTo(page: Page, account: string, organisation: string, tab: string) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: account }).click();
  await page.getByRole('complementary', { name: 'Organisations' }).getByRole('link', { name: organisation }).click();
  await expect(page.getByRole('heading', { level: 1, name: organisation })).toBeVisible();
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: tab }).click();
}

async function openJordansCase(page: Page, account = 'Lee Okafor (test)') {
  await signInTo(page, account, 'Harbourside Family Services (test)', 'Clients');
  await page.getByRole('searchbox', { name: 'Find a client' }).fill('jordan');
  await page.getByRole('list', { name: 'Matching clients' }).getByRole('link', { name: /Jordan Example/ }).click();
  await page.getByRole('listitem', { name: 'Family Support K-000001' }).getByRole('link', { name: 'Family Support' }).click();
  await expect(page.getByRole('heading', { name: 'Family Support K-000001' })).toBeVisible();
}

test('shows a case with its sessions and notes, including a corrected note', async ({ page }) => {
  await openJordansCase(page);
  const sessions = page.getByRole('region', { name: 'Sessions' });
  await expect(sessions.getByRole('listitem').filter({ hasText: '3 Feb 2026' })).toContainText('90 min, Face to face, Lee Okafor (test), 1 note');
  const notes = page.getByRole('list', { name: 'Notes, newest first' });
  await expect(notes.getByRole('listitem').filter({ hasText: 'Intake completed' })).toContainText('This note has a correction.');
  await expect(notes.getByRole('listitem').filter({ hasText: 'visits agreed as weekly' })).toContainText('Corrects the note from 3 Feb 2026');
});

test('records a session with a note, then changes its outcome', async ({ page }, info) => {
  await openJordansCase(page);
  await page.getByRole('button', { name: 'Record a session' }).click();
  const form = page.getByRole('form', { name: 'Record a session' });
  await form.getByLabel('Length (minutes)').fill('45');
  await form.getByLabel('Contact method').selectOption({ label: 'Video call' });
  const text = `Went through the budget together (${info.project.name}).`;
  await form.getByLabel('Case note (optional)').fill(text);
  await form.getByRole('button', { name: 'Save session' }).click();
  await expect(page.getByText('Session and note saved')).toBeVisible();

  const newest = page.getByRole('region', { name: 'Sessions' }).getByRole('listitem').first();
  await expect(newest).toContainText('45 min, Video call, Lee Okafor (test), 1 note');
  await expect(page.getByRole('list', { name: 'Notes, newest first' }).getByRole('listitem').first()).toContainText(text);

  await newest.getByRole('combobox').selectOption('did_not_attend');
  await expect(page.getByText('Session updated')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: 'Sessions' }).getByRole('listitem').first().getByRole('combobox')).toHaveValue('did_not_attend');
});

test('writes a note and corrects it without changing the original', async ({ page }, info) => {
  await openJordansCase(page);
  const write = page.getByRole('form', { name: 'Write a note' });
  await write.getByRole('button', { name: 'Save note' }).click();
  await expect(write.getByRole('alert')).toHaveText('Write the note.');
  const original = `Phoned about the school meeting on Tuesday (${info.project.name}).`;
  await write.getByLabel('New note').fill(original);
  await write.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText('Note saved')).toBeVisible();

  const notes = page.getByRole('list', { name: 'Notes, newest first' });
  await notes.getByRole('listitem').filter({ hasText: original }).getByRole('button', { name: 'Correct this note' }).click();
  const correct = page.getByRole('form', { name: 'Correct a note' });
  await correct.getByLabel('Correction').fill(`The meeting is on Wednesday (${info.project.name}).`);
  await correct.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Correction saved')).toBeVisible();
  await expect(notes.getByRole('listitem').filter({ hasText: original })).toContainText('This note has a correction.');
  await expect(notes.getByRole('listitem').first()).toContainText(`The meeting is on Wednesday (${info.project.name}).`);
});

test('an admin adds a member, changes what they can see, and switches them off', async ({ page }, info) => {
  await signInTo(page, 'Alex Rivera (test)', 'Harbourside Family Services (test)', 'Members');
  const name = `Robin ${info.project.name} (test)`;
  const add = page.getByRole('form', { name: 'Add a member' });
  await add.getByLabel('Name').fill(name);
  await add.getByLabel('Work email').fill(`robin.${info.project.name}@example.org`);
  await add.getByRole('button', { name: 'Add member' }).click();
  await expect(page.getByText(`${name} added`)).toBeVisible();

  const members = page.getByRole('region', { name: 'Members' });
  const robin = members.getByRole('listitem', { name });
  await expect(robin).toContainText("hasn't signed in yet");
  await robin.getByLabel('Contact details').click();
  await expect(page.getByText(`Contact details shown to ${name}`)).toBeVisible();
  await expect(robin.getByLabel('Contact details')).toBeChecked();

  // The organisation must keep an admin.
  await members.getByRole('listitem', { name: 'Alex Rivera (test)' }).getByLabel('Role for Alex Rivera (test)').selectOption('worker');
  await expect(members.getByRole('alert')).toContainText('at least one active admin');

  await robin.getByRole('button', { name: 'Switch off' }).click();
  await expect(page.getByRole('region', { name: 'Switched off' }).getByRole('listitem', { name })).toBeVisible();
});

test('workers cannot manage members', async ({ page }) => {
  await signInTo(page, 'Lee Okafor (test)', 'Harbourside Family Services (test)', 'Members');
  await expect(page.getByText('Only organisation admins can manage members.')).toBeVisible();
});

test('a CSnet staff member adds the first admin to an organisation that has none', async ({ page }, info) => {
  const organisation = info.project.name === 'desktop' ? 'Northside Youth Service (test)' : 'CSnet Template (test)';
  await signInTo(page, 'Sam Lee (test)', organisation, 'Members');
  await expect(page.getByText('has no admin yet')).toBeVisible();
  const add = page.getByRole('form', { name: 'Add the first admin' });
  await add.getByLabel('Name').fill('Nadia Example (test)');
  await add.getByLabel('Work email').fill(`nadia.${info.project.name}@example.org`);
  await add.getByRole('button', { name: 'Add admin' }).click();
  await expect(page.getByText('Nadia Example (test) added')).toBeVisible();
  await page.reload();
  await expect(page.getByText("You're not a member of this organisation")).toBeVisible();
});
