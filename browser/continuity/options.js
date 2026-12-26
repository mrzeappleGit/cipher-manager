import { validDomain } from "./filter.js";

const input = document.querySelector("input");
const status = document.querySelector("[role=status]");
async function render() {
  const list = document.querySelector("ul");
  const { origins } = await chrome.permissions.getAll();
  list.replaceChildren();
  for (const origin of origins ?? []) {
    const item = document.createElement("li");
    item.textContent = origin + " ";
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.onclick = async () => {
      await chrome.permissions.remove({ origins: [origin] });
      await render();
    };
    item.append(remove);
    list.append(item);
  }
}

document.querySelector("form").onsubmit = async event => {
  event.preventDefault();
  const domain = input.value.trim().toLowerCase();
  if (!validDomain(domain)) {
    status.textContent = "Enter a domain like edit.example without a scheme, wildcard, port or path.";
    return;
  }
  try {
    const granted = await chrome.permissions.request({ origins: ["https://" + domain + "/*"] });
    status.textContent = granted ? "Site allowed." : "Site access declined.";
    if (granted) input.value = "";
    await render();
  } catch { status.textContent = "Site access unavailable."; }
};
void render();
