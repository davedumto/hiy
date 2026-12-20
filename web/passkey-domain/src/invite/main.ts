import { macLink, parseInvitePath, webLink } from "./invite.ts";

const invite = parseInvitePath(location.pathname);
const show = (name: string): void => {
  document.querySelectorAll<HTMLElement>("[data-view]").forEach((el) => {
    el.hidden = el.dataset["view"] !== name;
  });
};
show(invite.kind);
if (invite.kind === "person") {
  document.querySelectorAll<HTMLElement>("[data-tag]").forEach((el) => {
    el.textContent = (el.textContent ?? "").replaceAll("{tag}", `@${invite.tag}`);
  });
}
const heading = document.querySelector<HTMLElement>("[data-view]:not([hidden]) h1");
if (heading?.textContent) document.title = heading.textContent;
document.querySelectorAll<HTMLAnchorElement>("[data-link=mac]").forEach((a) => (a.href = macLink(invite)));
document.querySelectorAll<HTMLAnchorElement>("[data-link=web]").forEach((a) => (a.href = webLink(invite)));
