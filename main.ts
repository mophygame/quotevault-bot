import { serve } from "https://deno.land";
import nacl from "https://esm.sh";
import { Image } from "https://deno.land";
import { render } from "https://deno.land";

// ================= 環境變數讀取 =================
const DISCORD_PUBLIC_KEY = Deno.env.get("DISCORD_PUBLIC_KEY")!;
const DISCORD_BOT_TOKEN = Deno.env.get("DISCORD_BOT_TOKEN")!;
const DISCORD_APP_ID = Deno.env.get("DISCORD_APP_ID")!;
const GAS_API_URL = Deno.env.get("GAS_API_URL")!;
const GAS_SECRET = Deno.env.get("GAS_SECRET")!;

// ================= 雙語系字典檔 =================
const I18N = {
  "zh-TW": {
    not_setup: "⚠️ **QuoteVault 尚未設定！**\n請伺服器管理員先使用 `/setup` 指令綁定「語錄集中頻道」後，即可開始珍藏語錄。",
    setup_done: "✅ **QuoteVault 設定完成！**\n往後所有珍藏的語錄圖片都會自動集中發送至：<#{channel}>\n目前介面語系：**繁體中文**",
    no_perm: "❌ 只有具備「管理伺服器」權限的管理員可以執行設定。",
    preview_title: "🎨 **QuoteVault 語錄預覽面板**（僅你可見）",
    preview_desc: "風格：**{style}** ｜ 亮度：**{brightness}%** ｜ 粗體：**{bold}**\n調整滿意後，點擊下方按鈕即可珍藏至指定頻道：",
    style_quote: "✨ 名言佳句",
    style_dark: "💀 黑歷史",
    btn_bright_up: "☀️ 調亮",
    btn_bright_down: "🌙 調暗",
    btn_bold: "🅱️ 粗體切換",
    btn_save: "📌 珍藏截圖",
    btn_cancel: "🗑️ 取消",
    saved_ephemeral: "✅ 已成功將語錄珍藏至 <#{channel}>！",
    cancelled: "🗑️ 已取消製作語錄。",
    vault_footer: "由 {user} 珍藏至 QuoteVault",
    jump_btn: "🔗 查看原始對話",
    on: "開啟",
    off: "關閉"
  },
  "en": {
    not_setup: "⚠️ **QuoteVault is not configured yet!**\nPlease ask a server admin to run `/setup` to bind a target quote channel first.",
    setup_done: "✅ **QuoteVault Setup Complete!**\nAll saved quotes will now be archived in: <#{channel}>\nLanguage: **English**",
    no_perm: "❌ Only members with 'Manage Server' permission can configure QuoteVault.",
    preview_title: "🎨 **QuoteVault Preview** (Only visible to you)",
    preview_desc: "Style: **{style}** ｜ Brightness: **{brightness}%** ｜ Bold: **{bold}**\nCustomize below and save when ready:",
    style_quote: "✨ Famous Quote",
    style_dark: "💀 Dark History",
    btn_bright_up: "☀️ Brighter",
    btn_bright_down: "🌙 Darker",
    btn_bold: "🅱️ Toggle Bold",
    btn_save: "📌 Save to Vault",
    btn_cancel: "🗑️ Cancel",
    saved_ephemeral: "✅ Quote successfully saved to <#{channel}>!",
    cancelled: "🗑️ Quote creation cancelled.",
    vault_footer: "Archived in QuoteVault by {user}",
    jump_btn: "🔗 Jump to Original Message",
    on: "ON",
    off: "OFF"
  }
};

function t(lang: string, key: string, vars: Record<string, string> = {}) {
  const dict = I18N[lang as "zh-TW" | "en"] || I18N["zh-TW"];
  let text = dict[key as keyof typeof dict] || key;
  for (const [k, v] of Object.entries(vars)) {
    text = text.replaceAll(`{${k}}`, v);
  }
  return text;
}

// ================= 中文字型快取（確保中文與英文都能完美渲染） =================
let fontCache: Uint8Array | null = null;
async function getFontBytes(): Promise<Uint8Array> {
  if (fontCache) return fontCache;
  // 載入開源思源黑體 Noto Sans TC (支援繁中、簡中、日文與英文)
  const res = await fetch("https://jsdelivr.net");
  fontCache = new Uint8Array(await res.arrayBuffer());
  return fontCache;
}

// ================= 核心繪圖引擎：合成語錄 PNG =================
async function generateQuoteImage(session: {
  authorName: string;
  avatarUrl: string;
  content: string;
  style: string;
  brightness: number;
  isBold: boolean;
}): Promise<Uint8Array> {
  const width = 1000;
  const height = 520;
  const isDarkHistory = session.style === "dark";

  // 1. 下載並處理大頭貼（轉為 Base64 嵌入 SVG，若為黑歷史模式則轉灰階）
  let avatarBase64 = "";
  try {
    const imgRes = await fetch(session.avatarUrl.replace(".webp", ".png") + "?size=512");
    const imgBuf = new Uint8Array(await imgRes.arrayBuffer());
    const img = await Image.decode(imgBuf);
    if (isDarkHistory) {
      img.saturation(0); // 黑歷史模式：去飽和度變黑白照
      img.contrast(0.25); // 提高戲劇張力對比度
    }
    const pngBytes = await img.encode();
    avatarBase64 = "data:image/png;base64," + btoa(String.fromCharCode(...pngBytes));
  } catch {
    avatarBase64 = "";
  }

  // 2. 文字自動換行計算（避免長句超出圖片邊界）
  const cleanText = (session.content || "(圖片或貼圖訊息)").replace(/[<>&'"]/g, (c) => {
    return { "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]!;
  });
  const lines: string[] = [];
  let currentLine = "";
  let currentWidth = 0;
  for (const char of cleanText) {
    if (char === "\n") {
      lines.push(currentLine);
      currentLine = "";
      currentWidth = 0;
      continue;
    }
    const charW = char.charCodeAt(0) > 255 ? 2 : 1; // 中文字算2單位，英數字算1單位
    if (currentWidth + charW > 26) {
      lines.push(currentLine);
      currentLine = char;
      currentWidth = charW;
    } else {
      currentLine += char;
      currentWidth += charW;
    }
  }
  if (currentLine) lines.push(currentLine);
  const displayLines = lines.slice(0, 6); // 最多顯示 6 行
  if (lines.length > 6) displayLines[5] += "...";

  const fontSize = displayLines.length <= 2 ? 42 : displayLines.length <= 4 ? 34 : 28;
  const lineHeight = fontSize * 1.45;
  const startY = 250 - ((displayLines.length - 1) * lineHeight) / 2;

  const textTspans = displayLines
    .map((line, idx) => `<tspan x="660" y="${startY + idx * lineHeight}">${line}</tspan>`)
    .join("");

  const safeAuthor = session.authorName.replace(/[<>&'"]/g, "");
  const fontWeight = session.isBold ? "700" : "400";
  const strokeWidth = session.isBold ? "1.4" : "0";
  const bgGradient = isDarkHistory
    ? `<stop offset="0%" stop-color="#050505"/><stop offset="100%" stop-color="#1a1a1a"/>`
    : `<stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/>`;
  const accentColor = isDarkHistory ? "#ef4444" : "#38bdf8";
  const quoteMark = isDarkHistory ? "“ BLACK HISTORY ”" : "“ QUOTE VAULT ”";

  // 3. 組合 SVG 畫布
  const svg = `
  <svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://w3.org">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">${bgGradient}</linearGradient>
      <linearGradient id="fade" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
        <stop offset="65%" stop-color="#09090b" stop-opacity="0.65"/>
        <stop offset="100%" stop-color="#09090b" stop-opacity="1"/>
      </linearGradient>
      <clipPath id="avatarClip"><rect x="0" y="0" width="460" height="${height}"/></clipPath>
    </defs>

    <!-- 背景 -->
    <rect width="${width}" height="${height}" fill="url(#bg)"/>

    <!-- 左側大頭貼與漸層融合 -->
    ${avatarBase64 ? `<image href="${avatarBase64}" x="0" y="0" width="460" height="${height}" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatarClip)"/>` : ""}
    <rect x="0" y="0" width="465" height="${height}" fill="url(#fade)"/>

    <!-- 頂部標籤裝飾 -->
    <text x="660" y="65" font-family="Noto Sans CJK TC, sans-serif" font-size="16" font-weight="700" fill="${accentColor}" text-anchor="middle" letter-spacing="4">${quoteMark}</text>

    <!-- 主語錄文字（支援粗體模擬描邊） -->
    <text font-family="Noto Sans CJK TC, sans-serif" font-size="${fontSize}" font-weight="${fontWeight}" stroke="#ffffff" stroke-width="${strokeWidth}" fill="#ffffff" text-anchor="middle">
      ${textTspans}
    </text>

    <!-- 底部作者署名 -->
    <line x1="560" y1="420" x2="760" y2="420" stroke="${accentColor}" stroke-width="2" stroke-opacity="0.6"/>
    <text x="660" y="458" font-family="Noto Sans CJK TC, sans-serif" font-size="24" font-weight="700" fill="#e2e8f0" text-anchor="middle">— ${safeAuthor}</text>
    <text x="975" y="500" font-family="sans-serif" font-size="13" fill="#64748b" text-anchor="end">QuoteVault</text>
  </svg>`;

  // 4. 轉為 PNG 並套用亮度調整（40% ~ 160%）
  const fontData = await getFontBytes();
  const pngRaw = await render(svg, {
    font: { fontBuffers: [fontData], defaultFontFamily: "Noto Sans CJK TC" }
  });

  if (session.brightness !== 100) {
    const finalImg = await Image.decode(pngRaw);
    finalImg.brightness(session.brightness / 100);
    return await finalImg.encode();
  }

  return pngRaw;
}

// ================= 互動按鈕面板建構器 =================
function buildPreviewComponents(sessionId: string, lang: string, currentStyle: string) {
  return [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: currentStyle === "quote" ? 1 : 2,
          label: t(lang, "style_quote"),
          custom_id: `qv_style_quote_${sessionId}`
        },
        {
          type: 2,
          style: currentStyle === "dark" ? 4 : 2,
          label: t(lang, "style_dark"),
          custom_id: `qv_style_dark_${sessionId}`
        },
        {
          type: 2,
          style: 2,
          label: t(lang, "btn_bright_up"),
          custom_id: `qv_bright_up_${sessionId}`
        },
        {
          type: 2,
          style: 2,
          label: t(lang, "btn_bright_down"),
          custom_id: `qv_bright_down_${sessionId}`
        },
        {
          type: 2,
          style: 2,
          label: t(lang, "btn_bold"),
          custom_id: `qv_bold_${sessionId}`
        }
      ]
    },
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 3, // 綠色確認按鈕
          label: t(lang, "btn_save"),
          custom_id: `qv_save_${sessionId}`
        },
        {
          type: 2,
          style: 2,
          label: t(lang, "btn_cancel"),
          custom_id: `qv_cancel_${sessionId}`
        }
      ]
    }
  ];
}

// ================= GAS API 呼叫封裝 =================
async function callGas(method: "GET" | "POST", payload: Record<string, unknown>) {
  const url = new URL(GAS_API_URL);
  url.searchParams.set("secret", GAS_SECRET);
  if (method === "GET") {
    for (const [k, v] of Object.entries(payload)) url.searchParams.set(k, String(v));
    const res = await fetch(url.toString());
    return await res.json();
  } else {
    const res = await fetch(url.toString(), {
      method: "POST",
headers: { "Content-Type": "application/json" },
body: JSON.stringify(payload)
});
return await res.json();
}
}

// ================= Discord Webhook / Followup 圖片上傳輔助 =================
async function sendDiscordWithImage(
url: string,
method: "POST" | "PATCH",
payloadJson: Record<string, unknown>,
imageBytes?: Uint8Array,
useBotAuth = false
) {
const headers: Record<string, string> = {};
if (useBotAuth) headers["Authorization"] = Bot ${DISCORD_BOT_TOKEN};
if (!imageBytes) {
headers["Content-Type"] = "application/json";
return await fetch(url, { method, headers, body: JSON.stringify(payloadJson) });
}
const form = new FormData();
form.append("payload_json", JSON.stringify(payloadJson));
form.append("files[0]", new Blob([imageBytes], { type: "image/png" }), "quotevault.png");
return await fetch(url, { method, headers, body: form });
}
// ================= 簽章驗證 =================
function verifySignature(req: Request, bodyText: string): boolean {
const sig = req.headers.get("X-Signature-Ed25519");
const timestamp = req.headers.get("X-Signature-Timestamp");
if (!sig || !timestamp) return false;
const hexToBytes = (hex: string) => new Uint8Array(hex.match(/.{1,2}/g)!.map((b) => parseInt(b, 16)));
return nacl.sign.detached.verify(
new TextEncoder().encode(timestamp + bodyText),
hexToBytes(sig),
hexToBytes(DISCORD_PUBLIC_KEY)
);
}
// ================= HTTP 伺服器主入口 =================
serve(async (req: Request) => {
const url = new URL(req.url);
// ★ 快捷路由：瀏覽器打開 /register 即可一鍵註冊 Discord 指令 ★
if (url.pathname === "/register") {
const commands = [
{
name: "QuoteVault",
name_localizations: { "zh-TW": "製作語錄 (QuoteVault)", "zh-CN": "制作语录 (QuoteVault)" },
type: 3 // Message Context Menu (右鍵/長按訊息觸發)
},
{
name: "setup",
description: "Configure QuoteVault target channel & language / 設定語錄集中頻道與語系",
default_member_permissions: "32", // MANAGE_GUILD (管理伺服器權限)
options: [
{
name: "channel",
description: "Target channel for archived quotes / 語錄集中發送頻道",
type: 7, // CHANNEL
channel_types:, // 文字頻道或公告頻道
required: true
},
{
name: "language",
description: "Bot display language / 機器人顯示語系",
type: 3, // STRING
required: false,
choices: [
{ name: "繁體中文 (Traditional Chinese)", value: "zh-TW" },
{ name: "English (英文)", value: "en" }
]
}
]
}
];
const res = await fetch(https://discord.com{DISCORD_APP_ID}/commands, {
method: "PUT",
headers: {
"Authorization": Bot ${DISCORD_BOT_TOKEN},
"Content-Type": "application/json"
},
body: JSON.stringify(commands)
});
const data = await res.json();
return new Response(JSON.stringify({ status: res.status, registered: data }, null, 2), {
headers: { "Content-Type": "application/json; charset=utf-8" }
});
}
if (req.method !== "POST") return new Response("QuoteVault Bot is running!", { status: 200 });
const bodyText = await req.text();
if (!verifySignature(req, bodyText)) {
return new Response("Invalid request signature", { status: 401 });
}
const interaction = JSON.parse(bodyText);
// 1. Discord Ping 驗證
if (interaction.type === 1) {
return Response.json({ type: 1 });
}
const guildId = interaction.guild_id;
const appId = interaction.application_id;
const token = interaction.token;
// 2. 處理指令觸發（/setup 或 右鍵 QuoteVault）
if (interaction.type === 2) {
const cmdName = interaction.data.name;
// (A) /setup 管理員設定指令
if (cmdName === "setup") {
const options = interaction.data.options || [];
const targetChannelId = options.find((o: { name: string }) => o.name === "channel")?.value;
const lang = options.find((o: { name: string }) => o.name === "language")?.value || "zh-TW";
const operator = interaction.member?.user?.username || "Admin";
// 立即延遲回應（避免 GAS 寫入超過 3 秒）
setTimeout(async () => {
await callGas("POST", {
action: "saveGuildConfig",
guildId,
guildName: "",
targetChannelId,
language: lang,
updatedBy: operator
});
await sendDiscordWithImage(
https://discord.com{appId}/${token}/messages/@original,
"PATCH",
{ content: t(lang, "setup_done", { channel: targetChannelId }) }
);
}, 0);
return Response.json({ type: 5, data: { flags: 64 } }); // 64 = Ephemeral (僅本人可見)
}
// (B) 右鍵／長按訊息 ➔ QuoteVault
if (cmdName === "QuoteVault") {
const targetMsgId = interaction.data.target_id;
const targetMsg = interaction.data.resolved.messages[targetMsgId];
const author = targetMsg.author;
// 優先取得該成員在該伺服器的「當下暱稱」，若無則用全域顯示名稱
const memberData = interaction.data.resolved.members?.[author.id];
const displayName = memberData?.nick || author.global_name || author.username;
const avatarHash = memberData?.avatar || author.avatar;
const avatarUrl = avatarHash
? https://discordapp.com{author.id}/${avatarHash}.png
: https://discordapp.com;
setTimeout(async () => {
// 1. 先檢查伺服器是否已設定目標貼圖頻道
const cfgRes = await callGas("GET", { action: "getGuildConfig", guildId });
const cfg = cfgRes.data;
const lang = cfg?.language || "zh-TW";
if (!cfg || !cfg.configured) {
await sendDiscordWithImage(
https://discord.com{appId}/${token}/messages/@original,
"PATCH",
{ content: t(lang, "not_setup") }
);
return;
}
// 2. 建立預覽工作階段並合成第一張預覽圖
const sesRes = await callGas("POST", {
action: "createSession",
guildId,
channelId: interaction.channel_id,
messageId: targetMsgId,
authorName: displayName,
avatarUrl,
content: targetMsg.content
});
const session = sesRes.data;
const pngBytes = await generateQuoteImage(session);
const styleLabel = session.style === "dark" ? t(lang, "style_dark") : t(lang, "style_quote");
const boldLabel = session.isBold ? t(lang, "on") : t(lang, "off");
await sendDiscordWithImage(
https://discord.com{appId}/${token}/messages/@original,
"PATCH",
{
content: ${t(lang, "preview_title")}\n${t(lang, "preview_desc", { style: styleLabel, brightness: String(session.brightness), bold: boldLabel })},
attachments: [],
components: buildPreviewComponents(session.sessionId, lang, session.style)
},
pngBytes
);
}, 0);
return Response.json({ type: 5, data: { flags: 64 } });
}
}
// 3. 處理預覽面板按鈕點擊（切換風格、調亮調暗、粗體切換、珍藏截圖）
if (interaction.type === 3) {
const customId: string = interaction.data.custom_id;
const parts = customId.split("");
const sessionId = parts.slice(-3).join(""); // 還原 Q_timestamp_rand
setTimeout(async () => {
const cfgRes = await callGas("GET", { action: "getGuildConfig", guildId });
const cfg = cfgRes.data;
const lang = cfg?.language || "zh-TW";
// (A) 取消按鈕
if (customId.startsWith("qv_cancel_")) {
await sendDiscordWithImage(
https://discord.com{appId}/${token}/messages/@original,
"PATCH",
{ content: t(lang, "cancelled"), attachments: [], components: [] }
);
return;
}
// (B) 珍藏截圖按鈕 ➔ 正式發送到指定貼圖頻道！
if (customId.startsWith("qv_save_")) {
const sesRes = await callGas("POST", { action: "getSession", sessionId });
const session = sesRes.data;
if (!session) return;
const pngBytes = await generateQuoteImage(session);
const creator = interaction.member?.user || interaction.user;
const jumpUrl = https://discord.com{guildId}/${session.channelId}/${session.messageId};
// 發送到伺服器指定的貼圖集中頻道
await sendDiscordWithImage(
https://discord.com{cfg.targetChannelId}/messages,
"POST",
{
embeds: [
{
color: session.style === "dark" ? 0xef4444 : 0x38bdf8,
image: { url: "attachment://quotevault.png" },
footer: { text: t(lang, "vault_footer", { user: creator.global_name || creator.username }) },
timestamp: new Date().toISOString()
}
],
components: [
{
type: 1,
components: [
{
type: 2,
style: 5, // 外部連結按鈕
label: t(lang, "jump_btn"),
url: jumpUrl
}
]
}
]
},
pngBytes,
true
);
// 更新操作者的個人預覽面板為完成狀態
await sendDiscordWithImage(
https://discord.com{appId}/${token}/messages/@original,
"PATCH",
{
content: t(lang, "saved_ephemeral", { channel: cfg.targetChannelId }),
attachments: [],
components: []
}
);
return;
}
// (C) 樣式 / 亮度 / 粗體即時更新按鈕
const updates: Record<string, unknown> = {};
if (customId.startsWith("qv_style_quote_")) updates.style = "quote";
if (customId.startsWith("qv_style_dark_")) updates.style = "dark";
if (customId.startsWith("qv_bright_up_")) updates.brightnessDelta = 20;
if (customId.startsWith("qv_bright_down_")) updates.brightnessDelta = -20;
if (customId.startsWith("qv_bold_")) updates.toggleBold = true;
const sesRes = await callGas("POST", { action: "updateSession", sessionId, updates });
const session = sesRes.data;
if (!session) return;
const pngBytes = await generateQuoteImage(session);
const styleLabel = session.style === "dark" ? t(lang, "style_dark") : t(lang, "style_quote");
const boldLabel = session.isBold ? t(lang, "on") : t(lang, "off");
await sendDiscordWithImage(
https://discord.com{appId}/${token}/messages/@original,
"PATCH",
{
content: ${t(lang, "preview_title")}\n${t(lang, "preview_desc", { style: styleLabel, brightness: String(session.brightness), bold: boldLabel })},
attachments: [],
components: buildPreviewComponents(session.sessionId, lang, session.style)
},
pngBytes
);
}, 0);
// 6 = DEFERRED_UPDATE_MESSAGE（原地更新預覽圖，不會跳出新訊息洗版）
return Response.json({ type: 6 });
}
return new Response("OK", { status: 200 });
});