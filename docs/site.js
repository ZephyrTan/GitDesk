const choices = document.querySelector(".choices");
const frame = document.querySelector(".frame");
const screenshot = frame.querySelector("img");
const caption = document.querySelector("figcaption span");
const original = document.querySelector("figcaption a");
const examples = {
  review: [screenshot.alt, caption.textContent],
  again: ["只对照上次审阅后的免运费门槛变动", "AI 把免运费门槛从 199 改到 209，只需复审这一处。"],
  history: ["合并详情列出第一父提交、来源和带入的提交", "逐个查看合并来源和带入的提交。时间精确到秒，分支名会标明依据。"],
  branch: ["分支面板列出本地和远端分支、收藏和包含状态", "筛选本地、远端和收藏的分支，查看哪些分支的最新提交已包含在当前分支里。"],
  commit: ["勾选订单目录下两个文件，保留未选的暂存文件", "只勾选 orders 目录的 2 个文件，已暂存的 OrderSummary.vue 留到下次提交。"]
};

choices.hidden = false;
let request = 0;
for (const button of choices.querySelectorAll("button")) {
  button.addEventListener("click", async () => {
    const id = ++request;
    const view = button.dataset.view;
    const [alt, description] = examples[view];
    const image = new Image();
    image.src = "assets/" + view + ".png" + new URL(screenshot.src).search;
    frame.setAttribute("aria-busy", "true");
    try {
      await image.decode();
      if (id !== request) return;
      for (const item of choices.querySelectorAll("button")) {
        item.setAttribute("aria-pressed", String(item === button));
      }
      frame.href = original.href = screenshot.src = image.src;
      screenshot.alt = alt;
      caption.textContent = description;
    } catch {
      if (id === request) caption.textContent = "示例加载失败，请再次点击重试。";
    } finally {
      if (id === request) frame.removeAttribute("aria-busy");
    }
  });
}
