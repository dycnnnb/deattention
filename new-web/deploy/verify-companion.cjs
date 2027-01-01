const {chromium} = require('../../web/.checks/node_modules/playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:1024,height:720}});
    const pet = page.locator('.bear-pet');
    for (const route of ['/', '/models.html','/studio/','/simulator/','/404.html']) {
      await page.goto('https://deattention.dycproject.dpdns.org'+route, {waitUntil:'domcontentloaded'});
      await pet.waitFor({timeout:8000});
      const box = await pet.boundingBox();
      console.log(route, box);
      assert.ok(box.width >= 44 && box.x >= 0 && box.x+box.width <= 1024);
      assert.match(await pet.locator('span').evaluate(el=>getComputedStyle(el).backgroundImage), /bear-rest/);
      if (route !== '/') continue;
      assert.match(await page.locator('.study-bear aside').innerText(),/我是小憩/);
      await page.mouse.move(box.x+29,box.y+25);
      await page.mouse.down();
      await page.mouse.move(540,400,{steps:12});
      await page.mouse.up();
      const drop = await pet.boundingBox();
      assert.ok(Math.abs(drop.x-511)<5);
      await page.mouse.move(530,390);
      await page.waitForTimeout(8000);
      const nearby = await pet.boundingBox();
      console.log('drop',drop,'walk',nearby);
      const distance = Math.hypot(drop.x-nearby.x,drop.y-nearby.y);
      assert.ok(distance>5 && distance<22);
      await page.waitForTimeout(2000);
      const later=await pet.boundingBox();
      const speed=Math.hypot(later.x-nearby.x,later.y-nearby.y)/2;
      console.log('px/s',speed);
      assert.ok(speed>7 && speed<12);
    }
  } finally { await browser.close(); }
})();
