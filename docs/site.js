const choices = document.querySelector(".choices");
const frame = document.querySelector(".frame");
const screenshot = frame.querySelector("img");
const caption = document.querySelector("figcaption span");
const original = document.querySelector("figcaption a");
const examples = {
  review: [screenshot.alt, caption.textContent],
  again: ["只对照上次审阅后的免运费门槛变动", "AI 把免运费门槛从 199 改到 209，只需复审这一处。"],
  branch: ["分支下拉框列出本地和远端分支", "输入分支名筛选。分支只在远端时，确认后创建同名本地跟踪分支。"],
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
