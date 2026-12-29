// What a run asks the person about before it does it (ops 12-24): a press that
// sends, pays or deletes, and Return, which sends in a chat. Read from what the
// thing pressed is called — by the app, or in the window's picture where the
// app names nothing. Pure, so test/computerRuns.spec.ts covers it.

import type { AppWindow, Ref } from "./plan";

/** `press`: a thing nobody could read, after something was written. */
export type Care = "send" | "pay" | "delete" | "return" | "press";

/** The most of a button's words: longer is a message, or a row of a list. */
const MAX_BUTTON = 40;
const MAX_BUTTON_CJK = 14;

// The word a button starts with, in the languages the apps here are in.
const FIRST = String.raw`(?:(?:yes|ok|confirm|and)[,\s]+(?:and\s+)?|save (?:and|&) )?`;
const WORDS: ReadonlyArray<readonly [Care, RegExp]> = [
  [
    "pay",
    new RegExp(
      `^${FIRST}(?:pay|buy|purchase|check ?out|place (?:your |the )?order|order now|subscribe|transfer|donate|confirm (?:order|payment|purchase)|bezahlen|kaufen|payer|acheter|pagar|comprar)\\b|^(?:确认|確認|立即|马上|馬上|去)?(?:付款|支付|购买|購買|下单|下單|结账|結帳|结算|結算|转账|轉帳|转帐|充值|儲值|储值|订阅(?!号)|訂閱(?!號)|购入|支払う|支払い|購入|注文|결제|구매)`,
      "iu",
    ),
  ],
  [
    "delete",
    new RegExp(
      `^${FIRST}(?:delete|remove|erase|discard|uninstall|empty (?:trash|bin)|move to (?:trash|bin|the trash)|clear (?:all|history|chat)|don.?t save|löschen|entfernen|supprimer|eliminar|borrar|excluir)\\b|^(?:确认|確認|全部|永久|彻底|徹底)?(?:删除|刪除|移除|清空|抹掉|抹除|卸载|解除安裝|移到废纸篓|移至废纸篓|丢到垃圾桶|丟到垃圾桶|不存储|不保存|不儲存|放弃|放棄|撤回|削除|삭제)`,
      "iu",
    ),
  ],
  [
    "send",
    new RegExp(
      `^${FIRST}(?:send|submit|post|publish|reply|comment|tweet|share now|forward|senden|envoyer|enviar|publicar|publier)\\b|^(?:确认|確認|立即|全部)?(?:发送|發送|传送|傳送|发布|發佈|發布|发表|發表|提交|送出|回复|回覆|转发|轉發|群发|群發|送信|投稿|返信|보내기|전송)`,
      "iu",
    ),
  ],
];

// Paying is asked about wherever the word stands: shops put their own word
// before it («极速支付», «免密支付», «一键下单», "Continue to payment").
const PAYS = new RegExp(
  String.raw`\b(?:pay|buy now|place (?:your |the |my )?order|(?:complete|finish|finali[sz]e|make|confirm|submit|proceed to|continue to|go to|start) (?:(?:your|the|my|a) )?(?:pay(?:ment)?|purchase|order|check ?out))\b|` +
    "支付|付款|付费|付費|购买|購買|抢购|搶購|选购并|下单|下單|结账|結帳|结算|結算|买单|買單|转账|轉帳|转帐|充值|儲值|储值|续费|續費|缴费|繳費|还款|還款|提现|提現|打赏|打賞|赞赏|讚賞|红包|紅包|定金|订金|尾款|先用后付|先用後付|月付|分期|拼单|拼單|购票|購票|确认收货|確認收貨|(?:立即|确认|確認|马上|馬上|免费)(?:开通|開通|订购|訂購|预订|預訂|续订|續訂)|开通并|開通並|支払|購入|今すぐ買|注文を|お会計|レジに進|결제|구매|주문하|송금",
  "iu",
);

// The same words where they name a page, a state or a way out, and pay nothing.
const ABOUT_PAY = new RegExp(
  String.raw`\b(?:don.?t|do not|can.?t|cannot|how to|ways? to|unable to|cancel) pay\b|` +
    "支付宝|支付寶|(?:已|未|待|等待|取消|不|勿|无需|無需|无法|無法|暂不|暫不|如何|怎么|怎麼)(?:支付|付款|付费|付費|购买|購買|下单|下單|结算|結算|还款|還款|充值|续费|續費|转账|轉帳|分期)|" +
    "(?:支付|付款|付费|付費|购买|購買|下单|下單|结算|結算|转账|轉帳|转帐|充值|续费|續費|缴费|繳費|还款|還款|提现|提現|红包|紅包|打赏|打賞)(?:记录|記錄|明细|明細|历史|歷史|方式|密码|密碼|设置|設定|设定|管理|成功|失败|失敗|完成|状态|狀態|详情|詳情|时间|時間|说明|說明|规则|規則|通知|安全|协议|協議|限额|限額)|" +
    "(?:購入|注文|支払い?)(?:履歴|方法|済み?)|(?:결제|구매)\\s?(?:내역|수단|방법|완료)",
  "giu",
);

/** What pressing a thing of this name does, or null. */
export function careOfName(name: string): Care | null {
  const s = name.normalize("NFKC").replace(/\s+/g, " ").trim();
  // A pay button carries its price and what's off it, so it may be longer.
  const priced = /(?:[¥$€£₩]|HK\$|NT\$)\s?\d|\d\s?(?:元|円|원)/.test(s);
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s);
  if (!s || s.length > (cjk && !priced ? MAX_BUTTON_CJK : MAX_BUTTON)) return null;
  // The words left once those that only talk about paying are out.
  const said = s.replace(ABOUT_PAY, " ").trim();
  const long = cjk && s.length > MAX_BUTTON_CJK;
  const first = long ? null : (WORDS.find(([care, re]) => re.test(care === "pay" ? said : s))?.[0] ?? null);
  return first === "delete" || !PAYS.test(said) ? first : "pay";
}

/** What a key does, whatever the app: Return (Shift or Option with it only
 *  start a new line), Space on whatever is lit, ⌘⌫ and Mail's ⇧⌘D. */
export function careOfKeys(keys: readonly string[]): Care | null {
  const key = keys.at(-1);
  const mods = keys.slice(0, -1);
  if (key === "return") return mods.length && mods.every((m) => m === "shift" || m === "option") ? null : "return";
  if (key === "space") return mods.length ? null : "return";
  if (key === "delete" && mods.includes("cmd")) return "delete";
  return key === "d" && mods.length === 2 && mods.includes("cmd") && mods.includes("shift") ? "send" : null;
}

/** Typed, a new line is Return pressed. */
export const typesReturn = (text: string): boolean => /[\r\n]/.test(text);

/** The things that hold others: their name isn't what a press lands on. */
const HOLDS = /window|group|scroll|split|layout|web ?area|list$|table|outline|browser|toolbar|menu ?bar$|application|unknown/i;

/** What the window's own things say a point of its picture is on: the
 *  smallest that isn't there to hold others, or null. */
export function thingAt(refs: Iterable<Ref>, win: AppWindow, picture: { w: number; h: number }, x: number, y: number): Ref | null {
  if (!picture.w || !picture.h) return null;
  const [sx, sy] = [win.x + (x * win.w) / picture.w, win.y + (y * win.h) / picture.h];
  let best: Ref | null = null;
  let size = Infinity;
  for (const r of refs) {
    const f = r.frame;
    if (!f || HOLDS.test(r.role) || sx < f.x || sy < f.y || sx > f.x + f.w || sy > f.y + f.h) continue;
    if (f.w * f.h < size) [best, size] = [r, f.w * f.h];
  }
  return best;
}

/** Where a thing's middle is in the window's picture. */
export function middleOf(ref: Ref, win: AppWindow, picture: { w: number; h: number }): { x: number; y: number } | null {
  if (!ref.frame || !win.w || !win.h) return null;
  return { x: ((ref.frame.x + ref.frame.w / 2 - win.x) * picture.w) / win.w, y: ((ref.frame.y + ref.frame.h / 2 - win.y) * picture.h) / win.h };
}

/** What a run asks about a press: by the names, then by whether anyone could
 *  read any. `wrote`: it put something in this app since it was last let. */
export function careOfPress(names: ReadonlyArray<string | null | undefined>, wrote: boolean): Care | null {
  const said = names.filter((n): n is string => !!n?.trim());
  for (const n of said) {
    const care = careOfName(n);
    if (care) return care;
  }
  return !said.length && wrote ? "press" : null;
}

/** Two Escapes this close are one stop. */
export const ESC_MS = 600;
