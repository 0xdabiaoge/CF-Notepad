import { expect, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';

test('initializes the vault and edits a note on desktop and mobile', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '初始化私人记事本' })).toBeVisible();
  await page.getByLabel('部署初始化密钥').fill(process.env.CFNP_E2E_SETUP_SECRET || 'local-development-setup-only');
  await page.getByLabel('管理员账号').fill('browser-admin');
  await page.getByLabel('管理员密码', { exact: true }).fill('Browser-Only-Password-2026!');
  await page.getByLabel('确认密码').fill('Browser-Only-Password-2026!');
  await page.getByRole('button', { name: '继续' }).click();
  await expect(page.getByRole('heading', { name: '绑定身份验证器' })).toBeVisible();
  await page.getByText('无法扫描？查看密钥').click();
  const secret = (await page.locator('.secret-code').textContent())!.trim();
  const totp = new OTPAuth.TOTP({ issuer: 'CF Notepad', label: 'browser-admin', secret: OTPAuth.Secret.fromBase32(secret) });
  await page.getByLabel('6位验证码').fill(totp.generate({ timestamp: Date.now() - 30_000 }));
  await page.getByRole('button', { name: '完成初始化' }).click();
  await expect(page.getByRole('heading', { name: '保存恢复码' })).toBeVisible();
  await page.getByRole('button', { name: '我已妥善保存' }).click();
  await expect(page.getByText('CF Notepad').first()).toBeVisible();

  await page.locator('.sidebar .new-note').click();
  await page.getByLabel('笔记标题').fill('浏览器验收笔记');
  await page.locator('.tiptap').fill('这是一篇通过浏览器实际编辑并自动保存的私人笔记。');
  await expect(page.getByText('已保存', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: 'test-results/desktop-editor.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(350);
  await expect(page.getByLabel('笔记标题')).toBeVisible();
  await page.screenshot({ path: 'test-results/mobile-editor.png', fullPage: true });
  await page.getByTitle('返回笔记列表').click();
  await expect(page.getByText('浏览器验收笔记')).toBeVisible();
});
