// The extension's few words, in the browser's language.

const EN = {
  "ask.all": "Share Chrome's sign-ins with Mafold?",
  "ask.some": "Share the sign-ins of these sites with Mafold?",
  "ask.body": "They go to the Mafold app on this computer, nowhere else, and stay in step with Chrome. Chrome will ask you to allow it.",
  share: "Share",
  no: "Not now",
  working: "Sharing…",
  done: "Shared",
  "done.body": "You can close this tab and go back to Mafold.",
  refused: "Nothing was shared",
  close: "You can close this tab.",
  failed: "Mafold couldn't take them",
  gone: "Mafold isn't open",
  "gone.body": "Open the Mafold app on this computer, then start the import there again.",
  none: "Mafold isn't waiting for this",
  "none.body": "Start the import again in Mafold: Settings ▸ Connections ▸ Browsers.",
  "popup.off": "Nothing is shared with Mafold. Start in the Mafold app: Settings ▸ Connections ▸ Browsers.",
  "popup.all": "Every site's sign-in is shared with the Mafold app on this computer.",
  "popup.some": "The sign-ins of {n} sites are shared with the Mafold app on this computer.",
  "popup.stop": "Stop sharing",
};

const HANS = {
  "ask.all": "把 Chrome 的登录状态交给 Mafold?",
  "ask.some": "把这些网站的登录状态交给 Mafold?",
  "ask.body": "只交给这台电脑上的 Mafold,不会传到别处,之后跟着 Chrome 更新。Chrome 会再问你一次是否允许。",
  share: "交给 Mafold",
  no: "先不要",
  working: "正在交给 Mafold…",
  done: "好了",
  "done.body": "可以关掉这个标签页,回到 Mafold。",
  refused: "什么都没有交出去",
  close: "可以关掉这个标签页。",
  failed: "Mafold 没能收下",
  gone: "Mafold 没有打开",
  "gone.body": "打开这台电脑上的 Mafold,再从那里导入一次。",
  none: "Mafold 现在没有在等",
  "none.body": "回到 Mafold 再导入一次:设置 ▸ 连接 ▸ 浏览器。",
  "popup.off": "现在没有和 Mafold 共享登录状态。要开始,打开 Mafold:设置 ▸ 连接 ▸ 浏览器。",
  "popup.all": "所有网站的登录状态都和这台电脑上的 Mafold 共享。",
  "popup.some": "{n} 个网站的登录状态和这台电脑上的 Mafold 共享。",
  "popup.stop": "停止共享",
};

const HANT = {
  "ask.all": "把 Chrome 的登入狀態交給 Mafold?",
  "ask.some": "把這些網站的登入狀態交給 Mafold?",
  "ask.body": "只交給這台電腦上的 Mafold,不會傳到別處,之後跟著 Chrome 更新。Chrome 會再問你一次是否允許。",
  share: "交給 Mafold",
  no: "先不要",
  working: "正在交給 Mafold…",
  done: "好了",
  "done.body": "可以關掉這個分頁,回到 Mafold。",
  refused: "什麼都沒有交出去",
  close: "可以關掉這個分頁。",
  failed: "Mafold 沒能收下",
  gone: "Mafold 沒有開啟",
  "gone.body": "開啟這台電腦上的 Mafold,再從那裡匯入一次。",
  none: "Mafold 現在沒有在等",
  "none.body": "回到 Mafold 再匯入一次:設定 ▸ 連線 ▸ 瀏覽器。",
  "popup.off": "現在沒有和 Mafold 共享登入狀態。要開始,開啟 Mafold:設定 ▸ 連線 ▸ 瀏覽器。",
  "popup.all": "所有網站的登入狀態都和這台電腦上的 Mafold 共享。",
  "popup.some": "{n} 個網站的登入狀態和這台電腦上的 Mafold 共享。",
  "popup.stop": "停止共享",
};

const table = (lang) => (!/^zh/i.test(lang) ? EN : /hant|-(tw|hk|mo)/i.test(lang) ? HANT : HANS);

export const say = (key, n) => table(navigator.language)[key].replace("{n}", String(n ?? ""));
