const { chromium, expect } = require('../client/node_modules/@playwright/test');
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');

const resultsDir = path.join(__dirname, 'results');
const viewport = { width: 1366, height: 900 };
const baseURL = new URL(process.argv[2] || 'http://127.0.0.1:5175');
const browserPath = process.argv[3];
const email = 'a@nidshop.test';
const password = 'NidShop1!';
const search = page => page.getByPlaceholder('Поиск по названию, автору, тегу...');
const side = (page, title) => page.getByRole('button', { name: new RegExp('^' + title) });
const addText = page => page.getByRole('button', { name: /Текст Любой шрифт/ }).click();
const textInput = page => page.getByRole('textbox', { name: 'Текст слоя' });

async function openLogin(page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  return page.locator('form').filter({ has: page.getByPlaceholder('Email', { exact: true }) });
}

async function login(page) {
  const form = await openLogin(page);
  await form.getByPlaceholder('Email', { exact: true }).fill(email);
  await form.getByPlaceholder('Пароль', { exact: true }).fill(password);
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/login' &&
    r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Войти', exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(page).toHaveURL(/\/profile$/);
  await expect(form).toBeHidden();
}

const checks = [
  ['LAYOUT-01', 'Форма входа', async page => {
    const form = await openLogin(page);
    await expect(form.getByPlaceholder('Email', { exact: true })).toBeVisible();
    await expect(form.getByPlaceholder('Пароль', { exact: true })).toHaveAttribute('type', 'password');
    await expect(form.getByRole('button', { name: 'Войти', exact: true })).toBeVisible();
  }],
  ['LAYOUT-02', 'Экран маркета', async page => {
    await page.goto('/market');
    await expect(page.getByRole('heading', { name: /выбери свой стиль/i })).toBeVisible();
    await expect(search(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Фильтры' })).toBeVisible();
    await expect(page.getByText('Север', { exact: true })).toBeVisible();
    const preview = page.getByRole('img', { name: 'Север', exact: true }).first();
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  }],
  ['LAYOUT-03', 'Экран редактора', async page => {
    await page.goto('/create');
    await expect(page.getByRole('heading', { name: 'Создание мерча' })).toBeVisible();
    await expect(side(page, 'Перед')).toBeVisible();
    await expect(side(page, 'Зад')).toBeVisible();
    await expect(page.getByRole('button', { name: /Текст Любой шрифт/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Оформить заказ' })).toBeVisible();
  }],
  ['CASE-01', 'Вход покупателя', async page => {
    await login(page);
    await expect(page.getByTitle('Выйти', { exact: true })).toBeVisible();
  }],
  ['CASE-02', 'Поиск товара', async page => {
    await page.goto('/market');
    const product = page.getByText('Север', { exact: true });
    await expect(product).toBeVisible();
    await search(page).fill('несуществующий товар');
    await expect(product).toHaveCount(0);
    await expect(page.getByText('Найдено: 0 товаров')).toBeVisible();
    await search(page).fill('сев');
    await expect(product).toBeVisible();
  }],
  ['CASE-03', 'Добавление двустороннего макета в корзину', async page => {
    await login(page);
    await page.goto('/create');
    await addText(page);
    await textInput(page).fill('ЛР8 Перед');
    await side(page, 'Зад').click();
    await addText(page);
    await textInput(page).fill('ЛР8 Зад');
    await side(page, 'Перед').click();
    await expect(page.getByRole('button', { name: 'Удалить слой' })).toHaveCount(1);
    await expect(page.getByText('ЛР8 Перед', { exact: true }).first()).toBeVisible();

    const pending = page.waitForResponse(r => new URL(r.url()).pathname === '/api/cart/add-custom' &&
      r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Оформить заказ' }).click();
    const response = await pending;
    expect(response.status()).toBe(200);
    const design = response.request().postDataJSON();
    expect(design.thumbnailUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(design.backThumbnailUrl).toMatch(/^data:image\/jpeg;base64,/);
    await expect(page.getByRole('heading', { name: /Корзина/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Кастомный дизайн', exact: true })).toBeVisible();
  }],
];

async function main() {
  if (baseURL.protocol !== 'http:' || baseURL.hostname !== '127.0.0.1' || baseURL.username || baseURL.password) {
    throw new Error('Use the local NIDSHOP URL from Start-NIDSHOP.ps1.');
  }

  await mkdir(resultsDir, { recursive: true });
  const journal = {
    startedAt: new Date().toISOString(),
    baseURL: baseURL.origin,
    viewport,
    node: process.version,
    checks: [],
  };
  let browser;
  try {
    browser = await chromium.launch(browserPath ? { executablePath: browserPath } : { channel: 'chrome' });
    journal.browser = browser.version();
    for (const [id, title, check] of checks) {
      const context = await browser.newContext({ baseURL: baseURL.origin, viewport, locale: 'ru-RU' });
      const started = Date.now();
      const result = { id, title, status: 'passed' };
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        try {
          await check(page);
        } catch (error) {
          result.status = 'failed';
          result.error = error.message;
        }
        try {
          const screenshot = id + '.png';
          await page.screenshot({ path: path.join(resultsDir, screenshot), animations: 'disabled' });
          result.screenshot = screenshot;
        } catch (error) {
          result.status = 'failed';
          result.screenshotError = error.message;
        }
      } catch (error) {
        result.status = 'failed';
        result.error = error.message;
      } finally {
        await context.close();
      }
      result.durationMs = Date.now() - started;
      journal.checks.push(result);
      console.log(id, result.status, result.durationMs + ' ms', result.error || result.screenshotError || '');
    }
  } catch (error) {
    journal.runError = error.message;
  } finally {
    await browser?.close();
    journal.passed = journal.checks.filter(check => check.status === 'passed').length;
    journal.failed = journal.checks.filter(check => check.status === 'failed').length;
    await writeFile(path.join(resultsDir, 'results.json'), JSON.stringify(journal, null, 2) + '\n');
  }
  if (journal.runError) console.error(journal.runError);
  console.log('Passed: %d of %d', journal.passed, checks.length);
  if (journal.runError || journal.passed !== checks.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
