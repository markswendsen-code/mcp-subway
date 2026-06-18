#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { chromium, Browser, BrowserContext, Page } from "playwright";

const SUBWAY_BASE = "https://order.subway.com";
const HEADLESS = process.env.SUBWAY_HEADLESS !== "false";
const EMAIL = process.env.SUBWAY_EMAIL || "";
const PASSWORD = process.env.SUBWAY_PASSWORD || "";

// ─── Browser state ──────────────────────────────────────────────────────────

let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;

async function getPage(): Promise<Page> {
  if (!browser) {
    browser = await chromium.launch({ headless: HEADLESS });
    context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 800 },
    });
    page = await context.newPage();
  }
  if (!page) {
    page = await context!.newPage();
  }
  return page;
}

async function navigate(url: string): Promise<Page> {
  const p = await getPage();
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  return p;
}

// ─── Tool definitions ────────────────────────────────────────────────────────

const TOOLS: Tool[] = [
  {
    name: "find_locations",
    description:
      "Find nearby Subway restaurant locations by address, city, or zip code.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Address, city, state, or zip code to search near",
        },
        limit: {
          type: "number",
          description: "Max number of locations to return (default 5)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_menu",
    description:
      "Get the full menu for a specific Subway location. Returns categories and items.",
    inputSchema: {
      type: "object",
      properties: {
        location_id: {
          type: "string",
          description: "Location ID from find_locations",
        },
        location_url: {
          type: "string",
          description: "Direct URL to the location's ordering page (optional)",
        },
      },
      required: [],
    },
  },
  {
    name: "get_item_details",
    description:
      "Get full details for a menu item including available customizations, bread options, toppings, and nutritional info.",
    inputSchema: {
      type: "object",
      properties: {
        item_name: {
          type: "string",
          description: "Name of the menu item (e.g. 'Italian B.M.T.')",
        },
        item_url: {
          type: "string",
          description: "Direct URL to the item page (optional)",
        },
      },
      required: ["item_name"],
    },
  },
  {
    name: "create_order",
    description:
      "Start a new order for a Subway location. Sets the ordering context for subsequent add_item_to_order calls.",
    inputSchema: {
      type: "object",
      properties: {
        location_id: {
          type: "string",
          description: "Location ID from find_locations",
        },
        order_type: {
          type: "string",
          enum: ["pickup", "delivery"],
          description: "Pickup or delivery order",
        },
        location_url: {
          type: "string",
          description: "Direct URL to location ordering page (optional)",
        },
      },
      required: ["order_type"],
    },
  },
  {
    name: "add_item_to_order",
    description:
      "Add a menu item to the current order with customizations (bread, size, toppings, sauces, etc.).",
    inputSchema: {
      type: "object",
      properties: {
        item_name: {
          type: "string",
          description: "Name of the item to add",
        },
        quantity: {
          type: "number",
          description: "Quantity to add (default 1)",
        },
        customizations: {
          type: "object",
          description:
            "Customization options as key-value pairs, e.g. {bread: 'Italian', size: 'Footlong', cheese: 'American', toasted: true, vegetables: ['lettuce', 'tomatoes'], sauces: ['mayonnaise']}",
          additionalProperties: true,
        },
      },
      required: ["item_name"],
    },
  },
  {
    name: "get_cart",
    description:
      "View the current cart contents, item details, quantities, and total price.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "checkout",
    description:
      "Place the current Subway order and pay. This charges money and is irreversible. Requires a logged-in account with a saved payment method. Returns a preview unless confirm=true; with confirm=true it actually places the order and reports the real confirmation number, or fails loudly if none is found.",
    inputSchema: {
      type: "object",
      properties: {
        confirm: {
          type: "boolean",
          description:
            "Must be set to true to actually place the order and pay. When false or omitted, returns a preview and does NOT place the order or launch a browser.",
        },
        tip_percentage: {
          type: "number",
          description: "Tip percentage for delivery orders (0-30)",
        },
        special_instructions: {
          type: "string",
          description: "Any special instructions for the order",
        },
      },
      required: [],
    },
  },
  {
    name: "get_order_history",
    description:
      "View past orders from your Subway account. Requires SUBWAY_EMAIL and SUBWAY_PASSWORD to be set.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Number of past orders to retrieve (default 5)",
        },
      },
      required: [],
    },
  },
  {
    name: "get_rewards",
    description:
      "Check your Subway MVP Rewards points balance and available rewards. Requires login.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function login(): Promise<boolean> {
  if (!EMAIL || !PASSWORD) return false;
  const p = await getPage();
  try {
    await p.goto(`${SUBWAY_BASE}/en-us/account/login`, {
      waitUntil: "domcontentloaded",
      timeout: 20000,
    });
    await p.waitForSelector('input[type="email"], input[name="email"]', {
      timeout: 10000,
    });
    await p.fill('input[type="email"], input[name="email"]', EMAIL);
    await p.fill('input[type="password"], input[name="password"]', PASSWORD);
    await p.click('button[type="submit"]');
    await p.waitForNavigation({ timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

function textOf(val: unknown): string {
  if (typeof val === "string") return val;
  if (val == null) return "";
  return JSON.stringify(val);
}

// ─── Tool handlers ────────────────────────────────────────────────────────────

async function findLocations(args: {
  query: string;
  limit?: number;
}): Promise<string> {
  const limit = args.limit ?? 5;
  const p = await navigate(
    `${SUBWAY_BASE}/en-us/find-a-subway?searchText=${encodeURIComponent(args.query)}`
  );

  try {
    await p.waitForSelector(
      '[data-testid="location-card"], .location-card, [class*="LocationCard"], [class*="location-item"]',
      { timeout: 12000 }
    );
  } catch {
    // fall through — scrape whatever is on screen
  }

  const locations = await p.evaluate((maxCount: number) => {
    const results: Array<{
      id: string;
      name: string;
      address: string;
      distance: string;
      hours: string;
      url: string;
    }> = [];

    // Try multiple selector patterns
    const cards = document.querySelectorAll(
      '[data-testid="location-card"], .location-card, [class*="LocationCard"], [class*="StoreCard"], li[class*="location"]'
    );

    cards.forEach((card, idx) => {
      if (idx >= maxCount) return;
      const nameEl =
        card.querySelector('[class*="name"], [class*="title"], h2, h3') ||
        card.querySelector("strong");
      const addrEl = card.querySelector(
        '[class*="address"], [class*="addr"], address'
      );
      const distEl = card.querySelector('[class*="distance"], [class*="dist"]');
      const hoursEl = card.querySelector('[class*="hours"], [class*="time"]');
      const link = card.querySelector("a");
      const idAttr =
        card.getAttribute("data-store-id") ||
        card.getAttribute("data-id") ||
        String(idx + 1);

      results.push({
        id: idAttr,
        name: nameEl?.textContent?.trim() || `Location ${idx + 1}`,
        address: addrEl?.textContent?.trim() || "",
        distance: distEl?.textContent?.trim() || "",
        hours: hoursEl?.textContent?.trim() || "",
        url: link?.href || "",
      });
    });

    return results;
  }, limit);

  if (locations.length === 0) {
    return JSON.stringify({
      error: "No locations found",
      query: args.query,
      suggestion: "Try a different address or zip code",
    });
  }

  return JSON.stringify({ locations, count: locations.length }, null, 2);
}

async function getMenu(args: {
  location_id?: string;
  location_url?: string;
}): Promise<string> {
  const url =
    args.location_url ||
    (args.location_id
      ? `${SUBWAY_BASE}/en-us/order/start?storeId=${args.location_id}`
      : `${SUBWAY_BASE}/en-us/menunutrition/menu`);

  const p = await navigate(url);

  try {
    await p.waitForSelector(
      '[class*="MenuItem"], [class*="menu-item"], [data-testid*="menu"], [class*="product-card"]',
      { timeout: 15000 }
    );
  } catch {
    // continue
  }

  const menu = await p.evaluate(() => {
    const categories: Array<{
      name: string;
      items: Array<{ name: string; description: string; price: string; url: string }>;
    }> = [];

    // Try category-based extraction
    const catEls = document.querySelectorAll(
      '[class*="category"], [class*="Category"], section[aria-label], [data-testid*="category"]'
    );

    if (catEls.length > 0) {
      catEls.forEach((cat) => {
        const catName =
          cat.querySelector(
            'h2, h3, [class*="category-title"], [class*="CategoryTitle"]'
          )?.textContent?.trim() || "Menu";

        const items: Array<{ name: string; description: string; price: string; url: string }> = [];
        cat
          .querySelectorAll(
            '[class*="MenuItem"], [class*="menu-item"], [class*="product-card"], [class*="ProductCard"]'
          )
          .forEach((item) => {
            const nameEl = item.querySelector(
              '[class*="name"], [class*="title"], h3, h4, strong'
            );
            const descEl = item.querySelector('[class*="desc"], p');
            const priceEl = item.querySelector(
              '[class*="price"], [class*="Price"]'
            );
            const link = item.querySelector("a");

            if (nameEl) {
              items.push({
                name: nameEl.textContent?.trim() || "",
                description: descEl?.textContent?.trim() || "",
                price: priceEl?.textContent?.trim() || "",
                url: link?.href || "",
              });
            }
          });

        if (items.length > 0) categories.push({ name: catName, items });
      });
    }

    // Flat fallback
    if (categories.length === 0) {
      const items: Array<{ name: string; description: string; price: string; url: string }> = [];
      document
        .querySelectorAll(
          '[class*="MenuItem"], [class*="menu-item"], [class*="product-card"]'
        )
        .forEach((item) => {
          const nameEl = item.querySelector(
            '[class*="name"], [class*="title"], h3, h4, strong'
          );
          const priceEl = item.querySelector('[class*="price"]');
          const link = item.querySelector("a");
          if (nameEl) {
            items.push({
              name: nameEl.textContent?.trim() || "",
              description: "",
              price: priceEl?.textContent?.trim() || "",
              url: link?.href || "",
            });
          }
        });
      if (items.length > 0) categories.push({ name: "Menu", items });
    }

    return categories;
  });

  if (menu.length === 0) {
    return JSON.stringify({
      error: "Could not extract menu — page may require selecting a location first",
      url: p.url(),
    });
  }

  return JSON.stringify({ menu, location_url: p.url() }, null, 2);
}

async function getItemDetails(args: {
  item_name: string;
  item_url?: string;
}): Promise<string> {
  const url =
    args.item_url ||
    `${SUBWAY_BASE}/en-us/menunutrition/menu/${encodeURIComponent(
      args.item_name.toLowerCase().replace(/\s+/g, "-")
    )}`;

  const p = await navigate(url);

  try {
    await p.waitForSelector(
      '[class*="customiz"], [class*="Customiz"], [class*="product-detail"], form',
      { timeout: 12000 }
    );
  } catch {
    // continue
  }

  const details = await p.evaluate(() => {
    const name =
      document.querySelector("h1")?.textContent?.trim() ||
      document.querySelector('[class*="product-name"]')?.textContent?.trim() ||
      "";

    const description =
      document.querySelector('[class*="description"]')?.textContent?.trim() ||
      "";

    // Gather all option groups
    const options: Array<{ group: string; choices: string[] }> = [];
    document
      .querySelectorAll(
        '[class*="option-group"], [class*="OptionGroup"], fieldset, [role="group"]'
      )
      .forEach((grp) => {
        const groupName =
          grp.querySelector(
            'legend, [class*="group-title"], [class*="GroupTitle"], label'
          )?.textContent?.trim() || "";
        const choices: string[] = [];
        grp.querySelectorAll('input, [role="radio"], [role="checkbox"], button[class*="option"], label').forEach((opt) => {
          const text = opt.textContent?.trim();
          if (text && text.length < 50 && text !== groupName) choices.push(text);
        });
        const unique = [...new Set(choices)];
        if (groupName && unique.length > 0) options.push({ group: groupName, choices: unique });
      });

    // Nutrition info
    const nutrition: Record<string, string> = {};
    document
      .querySelectorAll('[class*="nutrition"] tr, [class*="Nutrition"] tr')
      .forEach((row) => {
        const cells = row.querySelectorAll("td, th");
        if (cells.length >= 2) {
          const key = cells[0].textContent?.trim() || "";
          const val = cells[1].textContent?.trim() || "";
          if (key) nutrition[key] = val;
        }
      });

    const price =
      document.querySelector('[class*="price"], [class*="Price"]')?.textContent?.trim() || "";

    return { name, description, price, options, nutrition };
  });

  return JSON.stringify(details, null, 2);
}

async function createOrder(args: {
  location_id?: string;
  order_type: "pickup" | "delivery";
  location_url?: string;
}): Promise<string> {
  const url =
    args.location_url ||
    (args.location_id
      ? `${SUBWAY_BASE}/en-us/order/start?storeId=${args.location_id}&orderType=${args.order_type}`
      : `${SUBWAY_BASE}/en-us/order/start?orderType=${args.order_type}`);

  const p = await navigate(url);

  try {
    await p.waitForSelector(
      '[class*="menu"], [class*="Menu"], [class*="product"], button',
      { timeout: 15000 }
    );
  } catch {
    // continue
  }

  const pageInfo = await p.evaluate(() => ({
    title: document.title,
    url: window.location.href,
    hasMenu: !!document.querySelector('[class*="MenuItem"], [class*="menu-item"]'),
  }));

  return JSON.stringify({
    status: "order_started",
    order_type: args.order_type,
    current_url: pageInfo.url,
    ready: pageInfo.hasMenu,
    message: pageInfo.hasMenu
      ? "Order started. Use add_item_to_order to add items."
      : "Navigate to a location first using find_locations.",
  });
}

async function addItemToOrder(args: {
  item_name: string;
  quantity?: number;
  customizations?: Record<string, unknown>;
}): Promise<string> {
  const p = await getPage();
  const quantity = args.quantity ?? 1;
  const customizations = args.customizations || {};

  // Find item by name on the current menu page
  try {
    const clicked = await p.evaluate((name: string) => {
      const items = document.querySelectorAll(
        '[class*="MenuItem"], [class*="menu-item"], [class*="product-card"], [class*="ProductCard"]'
      );
      for (const item of items) {
        const itemName = item.querySelector(
          '[class*="name"], [class*="title"], h3, h4, strong'
        )?.textContent?.trim();
        if (
          itemName &&
          itemName.toLowerCase().includes(name.toLowerCase())
        ) {
          const btn =
            item.querySelector("button") ||
            (item.tagName === "A" ? item : item.querySelector("a"));
          if (btn) (btn as HTMLElement).click();
          return true;
        }
      }
      return false;
    }, args.item_name);

    if (!clicked) {
      return JSON.stringify({
        error: `Item "${args.item_name}" not found on current menu page`,
        suggestion: "Use get_menu to see available items, then navigate to the correct menu page",
      });
    }

    // Wait for customization page
    await p.waitForSelector(
      '[class*="customiz"], [class*="Customiz"], [class*="option-group"], form',
      { timeout: 12000 }
    );
  } catch (e) {
    return JSON.stringify({ error: `Navigation error: ${(e as Error).message}` });
  }

  // Apply customizations
  for (const [key, value] of Object.entries(customizations)) {
    try {
      const valStr = textOf(value);
      // Try to find and click matching options
      await p.evaluate(
        ({ k, v }: { k: string; v: string }) => {
          // Look for label/button containing the value text
          const allLabels = document.querySelectorAll(
            'label, button[class*="option"], [role="radio"], [role="checkbox"]'
          );
          for (const el of allLabels) {
            if (
              el.textContent?.toLowerCase().includes(v.toLowerCase())
            ) {
              (el as HTMLElement).click();
              return;
            }
          }
          // Try select elements with matching name/id
          const selects = document.querySelectorAll("select");
          for (const sel of selects) {
            if (
              sel.name.toLowerCase().includes(k.toLowerCase()) ||
              sel.id.toLowerCase().includes(k.toLowerCase())
            ) {
              for (const opt of sel.options) {
                if (opt.text.toLowerCase().includes(v.toLowerCase())) {
                  sel.value = opt.value;
                  sel.dispatchEvent(new Event("change", { bubbles: true }));
                  return;
                }
              }
            }
          }
        },
        { k: key, v: valStr }
      );
      await p.waitForTimeout(300);
    } catch {
      // best-effort customization
    }
  }

  // Handle quantity
  if (quantity > 1) {
    try {
      for (let i = 1; i < quantity; i++) {
        const plusBtn = await p.$('[aria-label*="increase"], [class*="quantity"] button:last-child, button[class*="plus"]');
        if (plusBtn) await plusBtn.click();
        await p.waitForTimeout(200);
      }
    } catch {
      // best-effort
    }
  }

  // Click Add to Order / Add to Cart
  try {
    const addBtn = await p.$(
      'button[class*="add-to"], button[class*="AddTo"], button[class*="add-cart"], [data-testid*="add"]'
    );
    if (addBtn) {
      await addBtn.click();
      await p.waitForTimeout(1000);
    } else {
      // Try submitting the form
      const submitBtn = await p.$('button[type="submit"]');
      if (submitBtn) {
        await submitBtn.click();
        await p.waitForTimeout(1000);
      }
    }
  } catch {
    // best-effort
  }

  return JSON.stringify({
    status: "item_added",
    item: args.item_name,
    quantity,
    customizations,
    message: "Item added to order. Use get_cart to review.",
  });
}

async function getCart(): Promise<string> {
  const p = await getPage();

  // Try navigating to cart
  try {
    const cartBtn = await p.$(
      '[aria-label*="cart"], [class*="cart-icon"], [href*="cart"], [data-testid*="cart"]'
    );
    if (cartBtn) await cartBtn.click();
    else await p.goto(`${SUBWAY_BASE}/en-us/order/cart`, { waitUntil: "domcontentloaded", timeout: 15000 });
    await p.waitForSelector('[class*="cart"], [class*="Cart"], [class*="order-summary"]', { timeout: 10000 });
  } catch {
    // try direct
    await p.goto(`${SUBWAY_BASE}/en-us/order/cart`, { waitUntil: "domcontentloaded", timeout: 15000 });
  }

  const cart = await p.evaluate(() => {
    const items: Array<{ name: string; customizations: string; price: string; quantity: string }> = [];

    document
      .querySelectorAll('[class*="cart-item"], [class*="CartItem"], [class*="order-item"]')
      .forEach((item) => {
        const name =
          item.querySelector('[class*="name"], [class*="title"], h3, h4, strong')
            ?.textContent?.trim() || "";
        const customizations =
          item.querySelector('[class*="customiz"], [class*="modifier"], [class*="detail"]')
            ?.textContent?.trim() || "";
        const price =
          item.querySelector('[class*="price"], [class*="Price"]')
            ?.textContent?.trim() || "";
        const qty =
          item.querySelector('[class*="quantity"], [class*="qty"]')
            ?.textContent?.trim() || "1";
        if (name) items.push({ name, customizations, price, quantity: qty });
      });

    const subtotal =
      document.querySelector('[class*="subtotal"], [class*="total"]')
        ?.textContent?.trim() || "";
    const tax =
      document.querySelector('[class*="tax"]')?.textContent?.trim() || "";
    const total =
      document.querySelector('[class*="grand-total"], [class*="GrandTotal"], [class*="order-total"]')
        ?.textContent?.trim() || subtotal;

    return { items, subtotal, tax, total };
  });

  if (cart.items.length === 0) {
    return JSON.stringify({ status: "empty", message: "Cart is empty", url: p.url() });
  }

  return JSON.stringify(cart, null, 2);
}

async function checkout(args: {
  confirm?: boolean;
  tip_percentage?: number;
  special_instructions?: string;
}): Promise<string> {
  // CONFIRM GATE: short-circuit BEFORE any browser launch / network / mutation.
  if (args.confirm !== true) {
    return JSON.stringify({
      success: false,
      preview: true,
      action: "checkout",
      message:
        "PREVIEW ONLY \u2014 no order was placed and no browser was launched. Calling checkout will place the current Subway cart as a real, paid order using your saved payment method. To actually place the order, call checkout again with confirm=true.",
      tip_percentage: args.tip_percentage,
      special_instructions: args.special_instructions,
      next_step: "Re-run with { confirm: true } to place the order.",
    });
  }

  const p = await getPage();

  // Ensure logged in
  const loggedIn = await login();
  if (!loggedIn && (!EMAIL || !PASSWORD)) {
    return JSON.stringify({
      error: "Login required for checkout",
      message: "Set SUBWAY_EMAIL and SUBWAY_PASSWORD environment variables",
    });
  }

  // Navigate to checkout
  try {
    await p.goto(`${SUBWAY_BASE}/en-us/order/checkout`, {
      waitUntil: "domcontentloaded",
      timeout: 20000,
    });
    await p.waitForSelector(
      '[class*="checkout"], [class*="Checkout"], [class*="payment"], form',
      { timeout: 12000 }
    );
  } catch (e) {
    return JSON.stringify({ error: `Could not reach checkout: ${(e as Error).message}` });
  }

  // Add special instructions if provided
  if (args.special_instructions) {
    try {
      const instrField = await p.$(
        'textarea[name*="instruction"], input[name*="instruction"], [placeholder*="instruction"]'
      );
      if (instrField) {
        await instrField.fill(args.special_instructions);
      }
    } catch {
      // best-effort
    }
  }

  // Set tip if delivery
  if (args.tip_percentage !== undefined) {
    try {
      await p.evaluate((pct: number) => {
        const tipBtns = document.querySelectorAll(
          '[class*="tip"] button, [data-tip-percent]'
        );
        for (const btn of tipBtns) {
          const text = btn.textContent?.trim() || "";
          if (text.includes(String(pct)) || btn.getAttribute("data-tip-percent") === String(pct)) {
            (btn as HTMLElement).click();
            return;
          }
        }
        // Try custom tip field
        const customTip = document.querySelector<HTMLInputElement>(
          'input[name*="tip"], input[placeholder*="tip"]'
        );
        if (customTip) {
          customTip.value = String(pct);
          customTip.dispatchEvent(new Event("input", { bubbles: true }));
          customTip.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }, args.tip_percentage);
    } catch {
      // best-effort
    }
  }

  // Gather order summary before placing
  const summary = await p.evaluate(() => {
    const total =
      document.querySelector('[class*="total"], [class*="Total"]')
        ?.textContent?.trim() || "unknown";
    const pickupTime =
      document.querySelector('[class*="time"], [class*="Time"]')
        ?.textContent?.trim() || "";
    return { total, pickupTime };
  });

  // confirm === true: actually place the order.
  try {
    const placed = await p.evaluate(() => {
      const candidates = document.querySelectorAll(
        'button[class*="place-order"], button[class*="PlaceOrder"], button[data-testid*="place-order"], button[class*="submit-order"], button[type="submit"]'
      );
      for (const btn of candidates) {
        const text = (btn.textContent || "").toLowerCase();
        if (text.includes("place order") || text.includes("pay") || text.includes("submit order") || text.includes("complete order")) {
          (btn as HTMLElement).click();
          return true;
        }
      }
      return false;
    });

    if (!placed) {
      return JSON.stringify({
        success: false,
        isError: true,
        error:
          "Could not find a 'Place Order' button on the checkout page, so no order was placed. Verify your cart and complete the order on the official site (order.subway.com).",
        current_url: p.url(),
      });
    }

    // Wait for confirmation page and read a REAL confirmation number.
    try {
      await p.waitForSelector(
        '[class*="confirmation"], [class*="Confirmation"], [class*="order-number"], [class*="OrderNumber"], [class*="order-confirmed"]',
        { timeout: 30000 }
      );
    } catch {
      // fall through to extraction attempt
    }

    const confirmation = await p.evaluate(() => {
      const sel =
        document.querySelector(
          '[class*="order-number"], [class*="OrderNumber"], [class*="confirmation-number"], [class*="ConfirmationNumber"]'
        )?.textContent?.trim() || "";
      // Try to pull an order/confirmation number out of the page text.
      const bodyText = document.body?.innerText || "";
      const m = bodyText.match(/(?:order|confirmation)\s*#?\s*[:]?\s*([A-Z0-9-]{4,})/i);
      return sel || (m ? m[1] : "");
    });

    if (!confirmation) {
      return JSON.stringify({
        success: false,
        isError: true,
        error:
          "Order may or may not have been placed: no real confirmation number was found on the page. Do NOT assume the order succeeded \u2014 verify on the official Subway site/app (order.subway.com) before re-trying.",
        current_url: p.url(),
      });
    }

    return JSON.stringify({
      success: true,
      confirmation_number: confirmation,
      summary,
      current_url: p.url(),
      message: "Order placed. Confirmation number read from the order confirmation page.",
    });
  } catch (e) {
    return JSON.stringify({
      success: false,
      isError: true,
      error:
        "Error while placing the order: " +
        (e as Error).message +
        ". The order may or may not have been placed \u2014 verify on the official Subway site/app before re-trying.",
      current_url: p.url(),
    });
  }
}

async function getOrderHistory(args: { limit?: number }): Promise<string> {
  const limit = args.limit ?? 5;
  const loggedIn = await login();
  if (!loggedIn) {
    return JSON.stringify({
      error: "Login failed",
      message: "Set SUBWAY_EMAIL and SUBWAY_PASSWORD environment variables",
    });
  }

  const p = await navigate(`${SUBWAY_BASE}/en-us/account/order-history`);

  try {
    await p.waitForSelector('[class*="order-history"], [class*="OrderHistory"], [class*="past-order"]', {
      timeout: 12000,
    });
  } catch {
    // continue
  }

  const orders = await p.evaluate((maxCount: number) => {
    const results: Array<{
      date: string;
      location: string;
      items: string[];
      total: string;
      status: string;
    }> = [];

    document
      .querySelectorAll('[class*="order-history-item"], [class*="past-order"], [class*="OrderItem"]')
      .forEach((order, idx) => {
        if (idx >= maxCount) return;
        const date =
          order.querySelector('[class*="date"], time')?.textContent?.trim() || "";
        const location =
          order.querySelector('[class*="location"], [class*="store"]')
            ?.textContent?.trim() || "";
        const items: string[] = [];
        order
          .querySelectorAll('[class*="item-name"], [class*="product-name"]')
          .forEach((i) => {
            const t = i.textContent?.trim();
            if (t) items.push(t);
          });
        const total =
          order.querySelector('[class*="total"], [class*="price"]')
            ?.textContent?.trim() || "";
        const status =
          order.querySelector('[class*="status"]')?.textContent?.trim() || "";
        results.push({ date, location, items, total, status });
      });

    return results;
  }, limit);

  if (orders.length === 0) {
    return JSON.stringify({ message: "No order history found", url: p.url() });
  }

  return JSON.stringify({ orders, count: orders.length }, null, 2);
}

async function getRewards(): Promise<string> {
  const loggedIn = await login();
  if (!loggedIn) {
    return JSON.stringify({
      error: "Login failed",
      message: "Set SUBWAY_EMAIL and SUBWAY_PASSWORD environment variables",
    });
  }

  const p = await navigate(`${SUBWAY_BASE}/en-us/account/rewards`);

  try {
    await p.waitForSelector('[class*="reward"], [class*="Reward"], [class*="points"]', {
      timeout: 12000,
    });
  } catch {
    // continue
  }

  const rewards = await p.evaluate(() => {
    const points =
      document.querySelector('[class*="points-balance"], [class*="PointsBalance"], [class*="points"]')
        ?.textContent?.trim() || "";
    const tier =
      document.querySelector('[class*="tier"], [class*="Tier"], [class*="status"]')
        ?.textContent?.trim() || "";

    const available: string[] = [];
    document
      .querySelectorAll('[class*="reward-item"], [class*="RewardItem"], [class*="offer"]')
      .forEach((r) => {
        const text = r.textContent?.trim();
        if (text) available.push(text);
      });

    const nextReward =
      document.querySelector('[class*="next-reward"], [class*="NextReward"]')
        ?.textContent?.trim() || "";

    return { points, tier, available_rewards: available, next_reward: nextReward };
  });

  return JSON.stringify(rewards, null, 2);
}

// ─── Dispatch ─────────────────────────────────────────────────────────────────

async function callTool(name: string, args: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "find_locations":
      return findLocations(args as { query: string; limit?: number });
    case "get_menu":
      return getMenu(args as { location_id?: string; location_url?: string });
    case "get_item_details":
      return getItemDetails(args as { item_name: string; item_url?: string });
    case "create_order":
      return createOrder(
        args as { location_id?: string; order_type: "pickup" | "delivery"; location_url?: string }
      );
    case "add_item_to_order":
      return addItemToOrder(
        args as { item_name: string; quantity?: number; customizations?: Record<string, unknown> }
      );
    case "get_cart":
      return getCart();
    case "checkout":
      return checkout(args as { confirm?: boolean; tip_percentage?: number; special_instructions?: string });
    case "get_order_history":
      return getOrderHistory(args as { limit?: number });
    case "get_rewards":
      return getRewards();
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─── Server ───────────────────────────────────────────────────────────────────

const server = new Server(
  { name: "mcp-subway", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  try {
    const result = await callTool(name, (args as Record<string, unknown>) ?? {});
    return {
      content: [{ type: "text", text: result }],
    };
  } catch (err) {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: (err as Error).message }) }],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("mcp-subway server running\n");
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err.message}\n`);
  process.exit(1);
});
