// jsdom 不计算布局，使用本机 Chrome 验证长记录和面板切换时的真实棋盘尺寸。
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');

async function checkLayout(browser, width, height, desktop) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(pathToFileURL(__dirname + '/index.html').href);
  // 固定回合，避免 AI 在测量之间推进到买股阶段。
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.locator('[data-n="6"]').click();
  await page.locator('#btn-local').click();
  const board = page.locator('#board');
  const toggle = page.locator('#sidebar-toggle');
  assert.equal(await toggle.isVisible(), desktop);
  const start = await board.boundingBox();
  assert(start && start.height > 200);
  await page.evaluate(() => {
    AcquireUI.game.log.push(...Array(30).fill('玩家 1 购入股票花费 $600'));
    AcquireUI.renderLog();
  });
  assert.deepEqual(await board.boundingBox(), start, '对局记录挤压棋盘');

  for (const id of ['chains', 'players', 'log']) {
    const panel = page.locator('#' + id + '-panel');
    const content = page.locator('#' + id);
    const tab = page.locator('#panel-tabs [aria-controls="' + id + '-panel"]');
    if (!desktop) await tab.click();
    assert(await content.isVisible());
    if (id === 'log') assert(await panel.evaluate(el => el.scrollHeight > el.clientHeight));
    await panel.locator('h2').click();
    await page.evaluate(() => AcquireUI.render());
    assert(await content.isHidden(), id + ' 未收起或渲染后被重置');
    assert.deepEqual(await board.boundingBox(), start);
    if (desktop) {
      const button = panel.locator('h2 button');
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      await button.press('Enter');
      assert(await content.isVisible());
    } else {
      assert.equal(await tab.getAttribute('aria-expanded'), 'false');
      await tab.click();
      assert(await content.isVisible());
      await page.keyboard.press('Escape');
      assert(await content.isHidden());
    }
    assert.deepEqual(await board.boundingBox(), start);
  }
  if (desktop) {
    // 收起整栏后，记录更新和切换回合都不能重新挤占棋盘。
    await page.locator('#players-panel h2 button').click();
    await toggle.click();
    await page.evaluate(() => AcquireUI.render());
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert(await page.locator('#sidebar').isHidden());
    const wide = await board.boundingBox();
    assert(wide.width > start.width && wide.height === start.height);
    assert.equal(wide.width, width - 2 * wide.x, '右侧仍留有空白');
    assert.equal((await page.locator('#bottom-bar').boundingBox()).width,
      (await page.locator('#board-wrap').boundingBox()).width);
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert(await page.locator('#players').isHidden(), '应保留单独收起的面板');
    assert(await page.locator('#chains').isVisible());
    assert.deepEqual(await board.boundingBox(), start);
    await toggle.click();
    await page.evaluate(() => {
      AcquireUI.game.currentPlayer = 0;
      AcquireUI.game.phase = 'buyStock';
      AcquireUI.render();
    });
    assert(await page.locator('#bottom-bar.buying').isVisible());
    assert.deepEqual(await board.boundingBox(), wide);
    await toggle.click();
    assert(await page.locator('#log-panel').isHidden());
    assert.deepEqual(await board.boundingBox(), start, '买股时棋盘位置变化');
    console.log('收起侧栏前后棋盘宽度', start.width, wide.width);
  }
  console.log(width + 'x' + height, '棋盘高度', start.height, '面板折叠与长记录检查通过');
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await checkLayout(browser, 1366, 768, true);
    await checkLayout(browser, 1920, 1080, true);
    await checkLayout(browser, 1024, 640, true);
    await checkLayout(browser, 390, 844, false);
    await checkLayout(browser, 844, 390, false);
  } finally {
    await browser.close();
  }
})();
