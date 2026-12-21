const choices = document.querySelector(".choices");
const frame = document.querySelector(".frame");
const screenshot = frame.querySelector("img");
const caption = document.querySelector("figcaption span");
const original = document.querySelector("figcaption a");
const examples = {
  review: [screenshot.alt, caption.textContent],
  again: ["只对照上次审阅后的免运费门槛变动", "AI 把免运费门槛从 199 改到 209，只需复审这一处。"],
  branch: ["分支选择窗口和当前项目", "在项目名下切换分支，右侧的对比基准可单独设置。"],
  commit: ["提交窗口按目录选中三个文件，并填写提交说明", "同一目录勾选 3 个文件，预览后再决定是否推送。"]
};

choices.hidden = false;
let request = 0;
for (const button of choices.querySelectorAll("button")) {
  button.addEventListener("click", async () => {
    const id = ++request;
    const view = button.dataset.view;
    const [alt, description] = examples[view];
    const image = new Image();
    image.src = "assets/" + view + ".png";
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
