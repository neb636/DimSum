import DefaultTheme from "vitepress/theme";
import type { Theme } from "vitepress";
import { h, nextTick, onMounted, watch } from "vue";
import { useRoute, withBase } from "vitepress";
import mediumZoom from "medium-zoom";
import "./custom.css";

const HERO_ALT = "The DimSum window: workspaces and worktrees on the left, an agent session with its overview and composer in the middle, and a side panel on the right";

/** The home page's window shot, under the hero and above the features, in the page's light or dark theme. */
function HomeShot() {
  return h("div", { class: "home-shot" }, [
    h("img", { class: "dark-only", src: withBase("/screenshots/workbench-dark.png"), alt: HERO_ALT, width: 1440, height: 920 }),
    h("img", { class: "light-only", src: withBase("/screenshots/workbench-light.png"), alt: HERO_ALT, width: 1440, height: 920 }),
  ]);
}

/** Screenshots open full size on click; attached again on each page, since the client router swaps the content. */
export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { "home-hero-after": HomeShot }),
  setup() {
    const route = useRoute();
    const zoom = () => mediumZoom(".vp-doc img:not(.no-zoom), .home-shot img", { background: "var(--vp-c-bg)", margin: 24 });
    onMounted(zoom);
    watch(() => route.path, () => nextTick(zoom));
  },
} satisfies Theme;
