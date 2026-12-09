/* t1138: local emoji list (no external CDN). ~200 common emoji in four categories; «پرکاربرد» is the per-user recents list. */
export type EmojiCategoryId = 'recent' | 'smileys' | 'hands' | 'symbols' | 'objects';
export type EmojiCategory = { id: EmojiCategoryId; label: string; items: readonly string[] };

const split = (s: string) => s.trim().split(/\s+/);

export const SMILEYS = split(`😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑
  🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯
  🤠 🥳 🥸 😎 🤓 🧐 😕 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱`);

export const HANDS = split(`👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐
  🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾`);

export const SYMBOLS = split(`❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ♥️ 💯 💢 💥 💫 💦 💨
  💬 💭 💤 ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ➗ ✖️ ❓ ❗ ‼️ ⁉️ ⚠️ 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ ⭐ 🌟 ✨ 🔔 🔕`);

export const OBJECTS = split(`📄 📃 📑 📊 📈 📉 📋 📌 📍 📎 🖇️ 📝 ✏️ ✒️ 🖊️ 📁 📂 🗂️ 📅 📆 🗓️ 📇 💼
  📞 ☎️ 📱 📲 💻 ⌨️ 🖥️ 🖨️ 📷 📸 🎥 🔊 📢 📣 ✉️ 📧 📨 📩 📤 📥 📦 🔒 🔓 🔑 🔍 🔎
  💰 💵 💳 🧾 🏦 ⏰ ⏳ ⌛ ⌚ 🎁 🎉 🎊 🌹 🥀 💐 🌸 🌷 🌺 🌻 ☀️ 🌙 🌈 ☕ 🍵`);

export const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  { id: 'recent', label: 'پرکاربرد', items: [] },
  { id: 'smileys', label: 'شکلک‌ها', items: SMILEYS },
  { id: 'hands', label: 'دست‌ها', items: HANDS },
  { id: 'symbols', label: 'قلب و نماد', items: SYMBOLS },
  { id: 'objects', label: 'اشیا', items: OBJECTS },
];

export const EMOJI_TOTAL = new Set([...SMILEYS, ...HANDS, ...SYMBOLS, ...OBJECTS]).size;
