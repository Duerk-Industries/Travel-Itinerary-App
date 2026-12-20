/**
 * E2E: links that arrive from outside (a password reset email, a sign-in somebody else started).
 */
import { test, expect } from '@playwright/test';
import { openLoginForm } from './ui';

test.describe('Account access links', () => {
  test('opens the reset form, hides the token and reports a dead link', async ({ page }) => {
    await page.goto('/reset-password#token=not-a-real-token');
    await expect(page.getByTestId('password-reset-form')).toBeVisible();
    expect(page.url()).not.toContain('not-a-real-token');
    await page.getByTestId('password-reset-new').fill('a-new-password');
    await page.getByTestId('password-reset-confirm').fill('a-new-password');
    await page.getByTestId('password-reset-submit').click();
    await expect(page.getByTestId('password-reset-error')).toContainText(/expired or was already used/);
    await page.getByTestId('password-reset-close').click();
    await expect(page.getByTestId('auth-forgot-password')).toBeVisible();
  });

  test('never signs in from a link another person sends', async ({ page }) => {
    const exchanges: string[] = [];
    page.on('request', (request) => { if (request.url().includes('/api/auth/exchange')) exchanges.push(request.url()); });
    await page.goto('/login?auth_code=somebody-elses-code');
    await expect(page.getByTestId('landing-login')).toBeVisible();
    expect(exchanges).toEqual([]);
    await page.goto('/login?token=eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJ4In0.x');
    await expect(page.getByTestId('landing-login')).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('eyJ1c2VySWQiOiJ4In0');
  });

  test('ties a Google sign-in to this browser', async ({ page }) => {
    let started = '';
    await page.route('**/api/auth/google?**', (route) => { started = route.request().url(); return route.fulfill({ status: 200, body: 'ok' }); });
    await openLoginForm(page);
    await page.getByTestId('auth-form-google').click();
    await expect.poll(() => started).toMatch(/challenge=[0-9a-f]{64}$/);
  });
});
