// Types into the app's sheets in WebKit (the iPhone Safari engine) with an iPhone profile, the way a
// person would: tap the field, then type. Run with the local server up: node test/webkit-type.mjs [url]
import { webkit, devices } from "playwright";

const BASE = process.argv[2] || "http://localhost:5310/";
const browser = await webkit.launch();
const iphone = devices["iPhone 13"];

// Host: make a bill, open "Add someone", type a name.
const host = await browser.newContext({ ...iphone });
const page = await host.newPage();
page.on("pageerror", (e) => console.log("page error:", e.message));
await page.goto(BASE + "#/");
await page.tap("[data-new]");
await page.waitForTimeout(500);
await page.tap(".sheet [name=me]");
await page.keyboard.type("Leon", { delay: 40 });
await page.tap(".sheet [name=title]");
await page.keyboard.type("Typing test", { delay: 40 });
const typed = await page.$eval(".sheet [name=me]", (i) => i.value);
console.log("New bill sheet, name field:", JSON.stringify(typed));
await page.tap(".sheet [data-go]");
await page.waitForURL(/#\/b\//, { timeout: 15000 });
await page.waitForTimeout(2500);
const url = page.url();
if (await page.$("[data-edit]") && (await page.textContent("[data-edit]")) === "Done") { await page.tap("[data-edit]"); await page.waitForTimeout(300); }

await page.tap("[data-add-person]");
await page.waitForTimeout(500);
await page.tap(".sheet [name=n]");
await page.keyboard.type("Mei", { delay: 40 });
const after = await page.$eval(".sheet [name=n]", (i) => ({ value: i.value, focused: document.activeElement === i }));
console.log("Add someone field after typing:", JSON.stringify(after));
// Wait past the 12 s refresh, type more, and see whether the field survives it.
await page.waitForTimeout(13000);
await page.keyboard.type("x", { delay: 40 });
const later = await page.$eval(".sheet [name=n]", (i) => ({ value: i.value, focused: document.activeElement === i }));
console.log("Same field after the 12 s refresh:", JSON.stringify(later));

// Friend: a phone that already used Pax as "Leon" opens the link and wants to join as Sam.
const friend = await browser.newContext({ ...iphone });
await friend.addInitScript(() => localStorage.setItem("pax.name", JSON.stringify("Leon")));
const fp = await friend.newPage();
await fp.goto(url);
await fp.waitForTimeout(3000);
const sheetText = await fp.$eval(".sheet", (s) => s.innerText).catch(() => "(no sheet)");
console.log("Friend sees:", JSON.stringify(sheetText.slice(0, 160)));
await fp.tap(".sheet [name=n]");
await fp.keyboard.type("Sam", { delay: 40 });
console.log("Friend name field after typing Sam:", JSON.stringify(await fp.$eval(".sheet [name=n]", (i) => i.value)));
await fp.tap(".sheet [data-go]");
await fp.waitForTimeout(2000);
console.log("Friend is now:", JSON.stringify(await fp.$eval(".chip.on", (c) => c.innerText.replace(/\n/g, " ")).catch(() => "(none)")));await browser.close();
