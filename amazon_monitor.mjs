import axios from 'axios';
import * as cheerio from 'cheerio';
import { google } from 'googleapis';
import { readFileSync, writeFileSync, existsSync } from 'fs';

const SCRIPT_DIR = new URL('.', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const CREDS_PATH = 'C:/Users/97254/.claude/google_creds.json';
const TOKEN_PATH = `${SCRIPT_DIR}/gmail_token.json`;
const SEEN_PATH = `${SCRIPT_DIR}/seen_products.json`;

const TO_EMAIL = 'oogleworkspace@shanidaus.com';
const TARGET_SELLER = 'Amazon Export Sales LLC';

// Amazon search URL: Pokemon TCG, Brand=Pokémon, Toys & Games category
const SEARCH_URL = 'https://www.amazon.com/s?k=pokemon+tcg&rh=p_89%3APok%C3%A9mon&i=toys-and-games&s=date-desc-rank';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept': 'text/html,application/xhtml+xml,application/xhtml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
};

// --- Gmail Auth ---
function getAuth() {
  const creds = process.env.GOOGLE_CREDS
    ? JSON.parse(process.env.GOOGLE_CREDS)
    : JSON.parse(readFileSync(CREDS_PATH));
  const { client_id, client_secret } = creds.installed;
  const auth = new google.auth.OAuth2(client_id, client_secret, 'http://localhost:3000');

  const tokenData = process.env.GMAIL_TOKEN
    ? JSON.parse(process.env.GMAIL_TOKEN)
    : existsSync(TOKEN_PATH)
      ? JSON.parse(readFileSync(TOKEN_PATH))
      : null;

  if (!tokenData) {
    console.error('טוקן Gmail לא נמצא. הרץ תחילה: node get_token.mjs');
    process.exit(1);
  }
  auth.setCredentials(tokenData);
  return auth;
}

// --- Send Email ---
async function sendEmail(auth, subject, body) {
  const gmail = google.gmail({ version: 'v1', auth });
  const message = [
    `To: ${TO_EMAIL}`,
    'Content-Type: text/html; charset=utf-8',
    'MIME-Version: 1.0',
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    '',
    body,
  ].join('\n');

  const encoded = Buffer.from(message).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: encoded },
  });
  console.log(`  מייל נשלח: ${subject}`);
}

// --- Load/Save seen products ---
function loadSeen() {
  if (!existsSync(SEEN_PATH)) return {};
  return JSON.parse(readFileSync(SEEN_PATH));
}

function saveSeen(seen) {
  writeFileSync(SEEN_PATH, JSON.stringify(seen, null, 2));
}

// --- Fetch Amazon search results ---
async function fetchSearchResults() {
  const res = await axios.get(SEARCH_URL, { headers: HEADERS, timeout: 15000 });
  const $ = cheerio.load(res.data);
  const products = [];

  $('[data-asin]').each((_, el) => {
    const asin = $(el).attr('data-asin');
    if (!asin || asin.length < 5) return;

    const titleEl = $(el).find('h2 a span, h2 span').first();
    const title = titleEl.text().trim();
    if (!title) return;

    const priceEl = $(el).find('.a-price .a-offscreen').first();
    const price = priceEl.text().trim() || 'לא ידוע';

    const linkEl = $(el).find('h2 a').first();
    const href = linkEl.attr('href') || '';
    const link = href.startsWith('http') ? href : `https://www.amazon.com${href}`;

    products.push({ asin, title, price, link });
  });

  return products;
}

// --- Check product page for seller ---
async function checkSeller(product) {
  try {
    const res = await axios.get(product.link, { headers: HEADERS, timeout: 15000 });
    const $ = cheerio.load(res.data);

    // Look for "Sold by" text in multiple possible locations
    const soldByText = $('*').filter((_, el) => {
      const text = $(el).text();
      return text.includes('Sold by') && text.includes(TARGET_SELLER);
    }).length > 0;

    if (soldByText) return true;

    // Also check the merchant info section
    const merchantInfo = $('#merchant-info, #tabular-buybox, #buybox').text();
    return merchantInfo.includes(TARGET_SELLER);
  } catch (err) {
    console.warn(`  לא ניתן לבדוק מוכר עבור ${product.asin}: ${err.message}`);
    return false;
  }
}

// --- Main ---
async function main() {
  console.log(`[${new Date().toLocaleString('he-IL')}] מתחיל סריקה של אמזון...`);

  const auth = getAuth();
  const seen = loadSeen();
  let newCount = 0;

  let products;
  try {
    products = await fetchSearchResults();
    console.log(`  נמצאו ${products.length} מוצרים בחיפוש`);
  } catch (err) {
    console.error('שגיאה בגישה לאמזון:', err.message);
    process.exit(1);
  }

  for (const product of products) {
    if (seen[product.asin]) continue;

    console.log(`  בודק מוכר עבור: ${product.title.slice(0, 60)}...`);
    const sellerMatch = await checkSeller(product);

    if (sellerMatch) {
      console.log(`  ✓ מוצר חדש עם המוכר הנכון: ${product.asin}`);
      const subject = `מוצר Pokemon TCG חדש באמזון: ${product.title}`;
      const body = `
        <div dir="rtl" style="font-family: Arial, sans-serif; font-size: 15px;">
          <h2>🎴 מוצר Pokemon TCG חדש נמצא באמזון!</h2>
          <p><strong>שם:</strong> ${product.title}</p>
          <p><strong>מחיר:</strong> ${product.price}</p>
          <p><strong>מוכר:</strong> ${TARGET_SELLER}</p>
          <p><a href="${product.link}" style="background:#f90; padding:10px 20px; color:#000; text-decoration:none; border-radius:4px; display:inline-block; margin-top:10px;">👉 לדף המוצר באמזון</a></p>
        </div>
      `;
      await sendEmail(auth, subject, body);
      seen[product.asin] = { title: product.title, date: new Date().toISOString() };
      newCount++;
    }

    // Small delay to be polite to Amazon
    await new Promise(r => setTimeout(r, 1500));
  }

  saveSeen(seen);

  if (newCount === 0) {
    console.log('  אין מוצרים חדשים.');
  } else {
    console.log(`  סה"כ ${newCount} מוצרים חדשים - מיילים נשלחו.`);
  }

  console.log('סריקה הסתיימה.\n');
}

main().catch(err => {
  console.error('שגיאה:', err.message);
  process.exit(1);
});
