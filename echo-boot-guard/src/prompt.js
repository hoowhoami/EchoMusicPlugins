/** 退出前的小卡片（仅用宿主主题变量，缺省回退到原配色） */
export function showPrompt(seconds, onKeep, onQuit) {
  if (typeof document === "undefined" || !document.body) {
    setTimeout(onQuit, seconds * 1000);
    return { close: function () {} };
  }

  const card = document.createElement("div");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "VIP领完即退");
  card.style.cssText = [
    "position:fixed", "right:24px", "bottom:24px", "z-index:2147483000",
    "width:308px", "box-sizing:border-box", "padding:16px",
    "border-radius:14px", "background:rgba(28,28,30,.94)", "color:#fff",
    "box-shadow:0 12px 36px rgba(0,0,0,.4)", "backdrop-filter:blur(12px)",
    "font:13px/1.5 system-ui,-apple-system,Segoe UI,sans-serif",
    "display:flex", "flex-direction:column", "gap:10px",
  ].join(";");

  const title = document.createElement("div");
  title.textContent = "今日已领完";
  title.style.cssText = "font-weight:600;font-size:14px;";

  const body = document.createElement("div");
  body.style.cssText = "opacity:.75;font-size:12.5px;";
  body.textContent = "还有 " + seconds + " 秒自动退出应用。";

  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:2px;";

  const keep = document.createElement("button");
  keep.type = "button";
  keep.textContent = "保留";
  keep.style.cssText = "padding:7px 14px;border-radius:9px;border:0;cursor:pointer;" +
    "background:var(--color-primary,#22c55e);color:var(--color-on-primary,#fff);font:inherit;font-weight:600;";

  const now = document.createElement("button");
  now.type = "button";
  now.textContent = "立即退出";
  now.style.cssText = "padding:7px 14px;border-radius:9px;cursor:pointer;font:inherit;" +
    "border:1px solid rgba(255,255,255,.22);background:transparent;color:inherit;";

  row.appendChild(now);
  row.appendChild(keep);
  card.appendChild(title);
  card.appendChild(body);
  card.appendChild(row);
  document.body.appendChild(card);

  let left = seconds;
  const tick = setInterval(function () {
    left -= 1;
    body.textContent = "还有 " + Math.max(0, left) + " 秒自动退出应用。";
    if (left <= 0) {
      done();
      onQuit();
    }
  }, 1000);

  function done() {
    clearInterval(tick);
    if (card.parentNode) card.parentNode.removeChild(card);
  }

  keep.addEventListener("click", function () { done(); onKeep(); });
  now.addEventListener("click", function () { done(); onQuit(); });

  return { close: done };
}
