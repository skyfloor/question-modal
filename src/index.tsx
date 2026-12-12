// ============================================================================
// Ask-User Plugin — Frontend (QwenPaw 2.x, v5)
//
// Two changes in this version:
//
// 1. NATIVE, EVENT-DRIVEN TRIGGER (no polling, no anchor hacks)
//    Registers through the host's tool-render channel:
//        window.QwenPaw.chat.toolRender(pluginId, "question_modal", Component)
//    The host's chat pipeline renders our component INSIDE the `question_modal`
//    tool message — the same place the approval card lives — and passes
//    `{ data }` whose `content[0].data.arguments` is the tool input and
//    `content[1].data.output` the tool result.  Rendering is driven by the
//    SSE stream, so it appears the moment the tool call arrives: no 2s poll,
//    no fixed-position layer, and it survives page reloads.
//
// 2. STYLING COPIED FROM THE HOST APPROVAL CARD
//    Verified against `ApprovalCard-ByshDbY1.css`:
//      card   : --app-surface-raised / --app-border / radius 12px /
//               --app-shadow-sm / padding 16px 20px
//      header : border-bottom 1px --app-border-subtle, icon --app-accent,
//               title 14px/600 --app-text, timer pill --app-fill-subtle
//      actions: flex, gap 8, justify-end, border-top --app-border-subtle
//      buttons: min-width 88px, height 36px, radius 8px, 13px/500;
//               secondary = transparent + 1.5px --app-border-strong;
//               primary   = linear-gradient(135deg, accent, accent-active)
//
// Requests: window.fetch + Authorization: Bearer <getApiToken()>.
// UI:       components from host.antd (never bundled).
//
// 3. AI ANALYSIS (v1.4.0)
//    The card header can carry a model "capsule", an AI/manual switch and a
//    「查看分析」button.  Markdown (`marked`, bundled — the host injects antd
//    but exposes no markdown renderer) renders the six-step recommendation in
//    a Popover bubble.
// ============================================================================

import { marked } from "marked";

const PLUGIN_ID = "question-modal";
const TOOL_NAME = "question_modal";

// Build tag baked into the bundle and posted on every strict-gate rejection.
// A「提交被拦」fires NO normal request and its toast is transient, so "the
// gate didn't fire" was impossible to distinguish from "the browser is still
// running the PREVIOUS bundle" (both leave no durable trace).  The card stamps
// its own tag onto the audit line so the two are told apart by evidence.
/** 自动提交最多尝试次数；用尽后停在末页等用户手动提交（裁定 q1）。 */
const AUTO_SUBMIT_MAX_TRIES = 3;

const BUNDLE_TAG = "gate-v2@2026.10.21";

function host(): any { return (window as any).QwenPaw?.host || {}; }
function chatApi(): any { return (window as any).QwenPaw?.chat || null; }
function antdLib(): any { return host().antd || {}; }
function iconLib(): any { return host().antdIcons || {}; }

// ── 内联 SVG 图标（2026-11-30 boss 需求：卡片不用 emoji 图标）──
// 自包含 SVG，不依赖宿主图标注册表（harness 环境无宿主图标也能渲染）。
// 保留伴生文字标签（如「附件」），只把 emoji 图形换成 SVG —— 这样视觉上
// 无 emoji，同时 hasText 文本判据不受影响（判据读文本节点，SVG 无文字）。
const QM_SVG: Record<string, string> = {
  // 附件（回形针）
  attach: "M16.5 6.5l-7.8 7.8a2.5 2.5 0 01-3.5-3.5l7.8-7.8a3.5 3.5 0 014.9 4.9l-7.8 7.8a1.5 1.5 0 01-2.1-2.1l7.1-7.1",
  // 暂停（双竖条）/ 播放（三角）
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  play: "M8 5l11 7-11 7z",
  // 恢复（环形箭头）
  restore: "M12 5a7 7 0 107 7M12 5l3-3M12 5l-3-3M19 12l-3-3M19 12l-3 3",
  // 警告（三角+感叹号）
  warn: "M12 3l9 16H3zM12 9v5M12 17h.01",
  // 对勾（状态 OK）
  check: "M5 13l4 4L19 7",
  // 编辑（铅笔）
  edit: "M4 20h4L20 8l-4-4L4 16zM14 6l4 4",
  // 时钟（时段行）
  clock: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2",
  // 锁（释放阻塞）
  lock: "M7 10V7a5 5 0 0110 0v3M6 10h12v10H6z",
  // 文档（标题）
  doc: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6",
  // 圆点（付费/免费/阻塞状态）——用 fill 圆，不用彩色 emoji
  dot: "M12 6a6 6 0 100 12 6 6 0 000-12z",
};

function svgIcon(R: any, name: keyof typeof QM_SVG, color = "currentColor", size = 14): any {
  return R.createElement("svg", {
    viewBox: "0 0 24 24", width: size, height: size,
    fill: name === "dot" || name === "pause" || name === "play" ? color : "none",
    stroke: name === "dot" || name === "pause" || name === "play" ? "none" : color,
    strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round",
    style: { verticalAlign: "-2px", flex: "none" }, "aria-hidden": "true",
  }, R.createElement("path", { d: QM_SVG[name] }));
}

// Title icon: an antd icon instead of the "" glyph.  Only names that exist
// in the host's 447-icon registry may be used (a missing one throws
// React #130), hence the guarded lookup with a text fallback.
const TITLE_ICON_NAMES = ["FormOutlined", "ProfileOutlined", "CheckSquareOutlined"];

function titleIconNode(R: any): any {
  const icons = iconLib();
  for (const name of TITLE_ICON_NAMES) {
    const Cmp = icons[name];
    if (Cmp) {
      return R.createElement(Cmp, {
        style: { color: "var(--app-accent, #ff7f16)", fontSize: 15 },
      });
    }
  }
  // 宿主无图标库时的兜底：内联 SVG（取代原  emoji）。
  return svgIcon(R, "doc", "var(--app-accent, #ff7f16)", 15);
}

// One-time stylesheet.  Injected at module scope (NOT inside a React effect)
// per the host's hook constraint.  Kept intentionally minimal: the user asked
// for the options to keep their original look, so only the card border is
// touched — and it now mirrors the composer input's own border.
function injectStyles(): void {
  try {
    const id = "question-modal-styles";
    if (document.getElementById(id)) return;
    const el = document.createElement("style");
    el.id = id;
    el.textContent = [
      // Match the composer input: 1px solid --app-border-strong, radius 12,
      // --app-surface-raised fill (see `.qwenpaw-sender-content` / `.ant-input`).
      // ── US-018: 全局盒模型归一 ──
      // 宿主没有 `*,*::before,*::after{box-sizing:border-box}` 重置（实测其
      // index css 只有 9 处零散 border-box），所以本插件所有元素默认是
      // content-box —— 内联 `width:min(460px,90vw)` 只算内容宽，加左右
      // padding 12×2 后实际占 24px 更多，实测 390 视口下算出 346 却占 372，
      // `maxHeight` 同理（内容 726 + padding = 752，溢出 780 视口）。
      // 这就是「宽度设了 90% 还是超、高度设了上限还是溢出」的真因。
      // 在本插件作用域内统一 border-box，后续所有面板的 width/maxHeight
      // 语义才是「含内边距的实际占位」。
      ".qm-card,.qm-card *,.qm-card *::before,.qm-card *::after,",
      ".qm-analysis-panel,.qm-analysis-panel *{box-sizing:border-box}",
      ".qm-card{",
      "border:1px solid var(--app-border-strong,rgba(127,127,127,0.45))!important;",
      "border-radius:12px!important;",
      "background:var(--app-surface-raised,#fff)!important;",
      "transition:border-color .16s ease,box-shadow .16s ease}",
      // ── Analysis markdown typography ──
      // The model's six-step reasoning comes back as markdown whose default
      // heading sizes (h1 2em, h2 1.5em…) dwarf the survey text and made the
      // bubble look like a different UI.  The user asked for ONE typographic
      // voice: the same size/colour/family as the questionnaire's own text
      // (option rows are 13px, body colour --app-text).  Every element is
      // therefore pinned to that scale; hierarchy is carried by weight and
      // spacing instead of size, and headings never exceed the body.
      ".qm-md{font-size:13px;line-height:1.65;color:var(--app-text,inherit);",
      "word-break:break-word}",
      ".qm-md>*:first-child{margin-top:0}",
      ".qm-md>*:last-child{margin-bottom:0}",
      ".qm-md h1,.qm-md h2,.qm-md h3,.qm-md h4,.qm-md h5,.qm-md h6{",
      "font-size:13px!important;font-weight:600!important;line-height:1.65!important;",
      "margin:10px 0 4px!important;color:var(--app-text,inherit)!important}",
      ".qm-md p,.qm-md li,.qm-md span,.qm-md div,.qm-md td,.qm-md th{",
      "font-size:13px!important;color:var(--app-text,inherit)}",
      ".qm-md ul,.qm-md ol{margin:4px 0!important;padding-left:20px}",
      ".qm-md li{margin:2px 0}",
      ".qm-md strong,.qm-md b{font-weight:600;color:var(--app-text,inherit)}",
      ".qm-md em{font-style:italic}",
      ".qm-md code{font-family:SF Mono,Monaco,Consolas,monospace;font-size:12px;",
      "background:var(--app-surface-subtle,rgba(127,127,127,0.1));",
      "border-radius:4px;padding:1px 4px}",
      ".qm-md pre{background:var(--app-surface-subtle,rgba(127,127,127,0.08));",
      "border-radius:8px;padding:8px 10px;overflow:auto;margin:6px 0}",
      ".qm-md pre code{background:transparent;padding:0}",
      // US-001: header 弹出层菜单项 hover 高亮（内联样式无法表达 :hover）。
      ".qm-hdr-menu-item:hover{background:var(--app-surface-subtle,rgba(127,127,127,0.08))}",
      // US-002: 模式下拉选项 hover 高亮（同上，:hover 需全局样式）。
      ".qm-mode-opt:hover{background:var(--app-surface-subtle,rgba(127,127,127,0.08))}",
      // US-005: 释放阻塞  icon hover（对齐 demo 的 iconbtn.warn:hover：
      // 边框转 warning 实色；内联样式无法表达 :hover）。
      ".qm-release-lock:hover{color:var(--app-warning-text,#d46b08)!important;",
      "border-color:var(--app-warning,#d46b08)!important}",
      ".qm-md blockquote{margin:6px 0;padding:2px 0 2px 10px;",
      "border-left:2px solid var(--app-border-strong,rgba(127,127,127,0.45));",
      "color:var(--app-text-secondary,inherit)}",
      ".qm-md hr{border:none;border-top:1px solid var(--app-border-subtle,rgba(127,127,127,0.18));",
      "margin:8px 0}",
      ".qm-md a{color:var(--app-accent, #ff7f16);text-decoration:none}",
      // ── 查看分析弹层：隐藏滚动条但保留滚轮/触控滚动（问题2）──
      // 面板用 maxHeight + overflow:auto 裁长内容，浏览器会画出可见滚动条；
      // 这里与模型列表 (:1436 scrollbarWidth:none) 保持一致——隐藏滚动条槽、
      // 仍可滚动。::-webkit-scrollbar 是伪元素，inline style 写不了，必须走 CSS。
      ".qm-bubble{scrollbar-width:none;-ms-overflow-style:none}",
      ".qm-bubble::-webkit-scrollbar{width:0;height:0;display:none}",
      // ── Narrow screens (phones) ──
      // On a phone the card's content box is only ~320px wide, yet the header's
      // right-hand control cluster (model capsule + AI/manual switch + view
      // button) measures ~319px and refuses to shrink (flex:none).  The title
      // therefore collapsed to a single character per line and the view button
      // was clipped off the card edge.
      //
      // Every rule below lives inside a media query, so a desktop viewport
      // (which never matches) renders exactly as before — the inline styles the
      // component sets are untouched, and only the `.qm-*` hooks are new.
      // `!important` is required because the component styles are inline.
      "@media (max-width:640px){",
      // Give the content back the space the wide padding was consuming.
      ".qm-card{padding:12px 14px!important}",
      // Stack the header: the title takes a full row and the controls drop to
      // a second one, so nothing has to be squeezed.
      ".qm-header{flex-wrap:wrap!important;align-items:flex-start!important;",
      "row-gap:10px!important}",
      ".qm-title{white-space:normal!important;word-break:break-word!important}",
      // Controls: full-width row of their own, wrapping instead of clipping.
      // US-006: 第二行控件区右对齐（demo v5 形态）。
      ".qm-actions{flex:1 1 100%!important;flex-wrap:wrap!important;",
      "justify-content:flex-end!important;gap:6px!important}",
      // The analysis bubble was a fixed 460px, which cannot fit a phone.
      // US-013: 口径统一为 100vw-44px（对齐 .qm-hdr-pop 与宽面板 width+maxWidth 双保险）。
      ".qm-bubble{width:auto!important;min-width:0!important;",
      "max-width:calc(100vw - 44px)!important}",
      // Footer keeps its four actions on one or two rows without squashing.
      ".qm-footer{flex-wrap:wrap!important;row-gap:8px!important}",
      // US-006: 窄屏下底部两键均分可用宽度（上一步 / 下一步·提交各占一半）。
      // 「上一步」的内联 marginRight:"auto" 在均分布局下必须归零。
      ".qm-footer button{flex:1 1 0!important;min-width:0!important}",
      ".qm-footer button:first-child{margin-right:0!important}",
      // US-006: header 弹出层（更多菜单 / 上下文气泡 / 模板选择 / 跳过确认 /
      // 模式下拉）统一挂 .qm-hdr-pop 类；窄屏下宽度封顶为视口减两侧边距，
      // 面板贴 right:0 与卡片右缘对齐，max-width 兜住不溢出屏幕。
      // US-012: 口径同步为 100vw-44px（对齐 demo v5 移动端 width 口径，与宽
      // 面板内联 width+maxWidth 双保险一致）；宽面板实际宽度由内联
      // style 控制，本规则对其余 .qm-hdr-pop（更多菜单/跳过确认）仅作超窄屏兜底。
      ".qm-hdr-pop{max-width:calc(100vw - 44px);z-index:10000}",
      "}",
      // ── 设置弹窗 UI（2026-11-12 柔和通透风，参照用户 HTML 稿）──
      // 字体沿用宿主继承（用户要求保持原字体）；颜色/圆角/布局对齐参考稿：
      // 主色统一取 var(--app-accent)（回落 #ff7f16）、主文字 #1e293b、
      // 次要 #64748b、分隔线 #f1f5f9、输入底 #f8fafc。
      // 2026-11-23：本块所有颜色已全部改为 CSS 变量，不再硬编码蓝色 ——
      // 否则宿主切主题时面板不跟随（实测过：面板蓝、卡片橙两张皮）。
      ".qm-set-wrap{font-size:13px;color:var(--app-text-primary,#1e293b);",
      "max-height:90vh;display:flex;flex-direction:column;overflow:hidden;",
      // 需求 1（2026-11-24）：删除确认气泡的定位基准
      "position:relative}",
      // 删除二次确认气泡（形态对齐问卷卡「释放确认」气泡：白底、细边、红确定键）
      ".qm-set-delconfirm{position:absolute;left:50%;top:34%;",
      "transform:translate(-50%,-50%);z-index:1300;width:300px;max-width:86%;",
      "padding:14px 16px;border-radius:10px;",
      "background:var(--app-bg-elevated,#fff);",
      "border:1px solid var(--app-border-strong,rgba(127,127,127,0.45));",
      "box-shadow:0 8px 24px rgba(0,0,0,0.18)}",
      ".qm-set-dctitle{font-size:13px;font-weight:600;margin-bottom:6px;",
      "overflow-wrap:anywhere}",
      ".qm-set-dcdesc{font-size:12px;line-height:1.6;",
      "color:var(--app-text-secondary,inherit)}",
      ".qm-set-dcbtns{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}",
      ".qm-set-dcok{background:#d92d20;color:#fff;border:none;font-weight:500}",
      ".qm-set-dcok:hover{background:#b42318}",
      // 中间内容区滚动（参考稿 .tab-content：flex:1 + 自身滚动），footer 不随内容滚走
      ".qm-set-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-width:none}",
      ".qm-set-scroll::-webkit-scrollbar{width:0;height:0;display:none}",
      // Modal 内容层归零内边距，由头部/页签/内容/底部各自控制留白（对齐参考稿 28px 栅格）
      ".qm-set-modal .ant-modal-content{padding:0;border-radius:20px;",
      "box-shadow:0 20px 40px -10px rgba(0,0,0,0.08);overflow:hidden}",
      ".qm-set-head{display:flex;align-items:center;justify-content:space-between;",
      "gap:12px;padding:18px 24px 6px;margin:0}",
      // 「生效标签」前缀 + 胶囊 组成一个右对齐的横向组（2026-11-13）。
      ".qm-set-runtime-wrap{display:inline-flex;align-items:center;gap:6px;",
      "white-space:nowrap}",
      ".qm-set-runtime-label{font-size:12px;font-weight:400;",
      "color:var(--app-text-secondary,#64748b)}",
      ".qm-set-runtime{font-size:12px;font-weight:500;color:var(--app-accent, #ff7f16);",
      "background:#eff6ff;padding:6px 12px;border-radius:20px;white-space:nowrap}",
      // 头部右侧组：模式胶囊 + ✕ 左右排列（boss 2026-11-15 四轮：间隔 4 → 6px）
      ".qm-set-right{display:flex;align-items:center;flex:0 0 auto;gap:6px;}",
      // ── 入口图标尺寸（boss 2026-11-15 六轮，红框标注「高度不对」）──
      // 真凶（已从宿主 console CSS 实证）：入口按钮位于 ChatActionGroup
      // 容器内，而宿主有一条命中它的规则——
      //   .ChatActionGroup-module__actionGroup__JK6ht button svg{
      //     width:var(--app-icon-md)!important;    /* = calc(16px*font-scale) */
      //     height:var(--app-icon-md)!important;
      //     stroke-width:1.75 }
      // 该规则 specificity=(0,1,2) 且带 !important，因此：
      //   ① SVG 的 width/height **属性**（最低优先级表现属性）无效；
      //   ② 单类名 .qm-entry-icon(0,1,0)+!important 也压不过它。
      // 于是图标被强制按 16px 渲染，永远比按钮文字(12px)高出一截——
      // 这正是红框里看到的现象。
      // 解法：重复类名把 specificity 提到 (0,2,0)+!important > (0,1,2)，
      // 尺寸取 1em → 恒等于按钮 font-size（12px），与文字等高。
      ".qm-entry-icon.qm-entry-icon.qm-entry-icon{",
      "width:1em!important;height:1em!important;",
      "flex:0 0 1em!important;display:inline-block!important;",
      "vertical-align:-0.125em;margin:0!important;padding:0!important;",
      "box-shadow:none!important;background:none}",
      ".qm-set-close{flex:0 0 auto;width:26px;height:26px;",
      "display:inline-flex;align-items:center;justify-content:center;border:0;",
      "border-radius:8px;background:transparent;cursor:pointer;font-size:13px;",
      "line-height:1;padding:0;color:var(--app-text-tertiary,#94a3b8);",
      "transition:background .15s ease,color .15s ease}",
      ".qm-set-close:hover{background:var(--app-fill-subtle,rgba(127,127,127,0.12));",
      "color:var(--app-text-primary,#1e293b)}",
      // 2026-11-13：胶囊改为纯展示（不可点），toggle 相关样式已移除。
      ".qm-set-title{font-size:20px;font-weight:600;line-height:1.3;letter-spacing:-0.5px}",
      ".qm-set-badge{font-size:11px;padding:2px 9px;border-radius:999px;",
      "background:var(--app-fill-subtle,rgba(127,127,127,0.14));",
      "color:var(--app-text-secondary,#4e5969);white-space:nowrap}",
      // 胶囊页签（参考稿 .tab-item）：灰底胶囊，激活 = 蓝底白字 + 柔光
      ".qm-set-tabs{display:flex;gap:8px;padding:10px 28px 20px;margin:0;border-bottom:0}",
      ".qm-set-tab{background:var(--app-fill-subtle,#f8fafc);border:0;cursor:pointer;",
      "font-size:13px;line-height:1;padding:8px 18px;border-radius:20px;",
      "color:var(--app-text-secondary,#64748b);font-weight:500;border-bottom:0;",
      "transition:all .2s cubic-bezier(.4,0,.2,1)}",
      ".qm-set-tab:hover{color:var(--app-text-primary,#1e293b);",
      "background:var(--app-fill-strong,#e2e8f0)}",
      // 选中态 = 参考稿激活胶囊：蓝底白字 + 投影（类名/结构不变，仅换视觉）。
      // hover 规则 specificity 更高，需显式钉住已选中项的悬停色。
      ".qm-set-tabon{background:var(--app-accent, #ff7f16);color:#fff;border-bottom:0;border-radius:20px;",
      "font-weight:500;box-shadow:0 4px 12px var(--app-accent-soft, rgba(255,127,22,.25))}",
      ".qm-set-tabon:hover{background:var(--app-accent, #ff7f16);color:#fff}",
      ".qm-set-subhint{font-size:12px;color:var(--app-text-tertiary,#86909c);margin:0 28px 6px}",
      // 加载骨架脉动（2026-11-13 方案A）：内容未定时占位，不渲染半成品设置行。
      // 尊重系统「减少动态效果」偏好：开启时不做动画，静态灰块同样能表达"加载中"。
      "@keyframes qm-set-pulse{0%,100%{opacity:.45}50%{opacity:.9}}",
      "@media (prefers-reduced-motion: reduce){",
      ".qm-set-skeleton>div{animation:none!important}}",
      // ── 设置面板移动端适配（2026-11-19 boss 反馈：窄屏显示有问题）──────
      // 问题一：5 个页签在 92vw 容器里被 flex 压缩，页签文字逐字竖排。
      // 问题二：表单行 grid「标签 minmax(0,1fr) + 控件 auto」，窄屏下
      //         标签列被控件列挤到每字一行（「默认答题模式」竖排）。
      // 解法：页签换行排布 + 文字不折行；表单行窄屏整体改单列块布局
      //         （复用 .qm-set-rowblock 既有模式：标签在上、控件占满下排）。
      // 仅 max-width:640px 生效，桌面渲染不变。
      "@media (max-width:640px){",
      ".qm-set-head{padding:14px 16px 4px;gap:8px}",
      // US-006: 页签改横向滚动（demo v5 形态）—— nowrap 不换行、超宽可滚；
      // 滚动条隐藏口径与 .qm-set-scroll 一致；页签 flex:0 0 auto 防被压缩。
      ".qm-set-tabs{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;",
      "scrollbar-width:none;padding:10px 16px 14px}",
      ".qm-set-tabs::-webkit-scrollbar{width:0;height:0;display:none}",
      ".qm-set-tab{white-space:nowrap;padding:7px 13px;flex:0 0 auto}",
      ".qm-set-wrap .qm-set-row{grid-template-columns:minmax(0,1fr);row-gap:6px;align-items:start}",
      ".qm-set-wrap .qm-set-row .qm-set-rowctl{min-width:0;flex:1 1 auto;justify-content:flex-start;",
      "flex-wrap:wrap;overflow-wrap:anywhere;word-break:break-word}",
      // 清理页操作按钮：窄屏下按钮被 flex 挤压导致「扫描」等两字竖排，
      // 文字不折行 + 按钮组允许换行排列。
      ".qm-set-stalebtns{flex-wrap:wrap}",
      ".qm-set-stalebtns .qm-set-btn{white-space:nowrap}",
      // US-007：时段卡字段网格窄屏单列；名称不再限宽。
      // 需求 3（2026-11-24 真机截图）：必须带 .qm-set-wrap 前缀提高特异性——
      // 基础规则 .qm-set-schedgrid{...1fr 1fr} 声明在本 media 块**之后**，
      // 同特异性时后者胜出，导致手机上仍是两列、下拉文字被截断。
      ".qm-set-wrap .qm-set-schedgrid{grid-template-columns:1fr}",
      ".qm-set-wrap .qm-set-schedgrid .qm-set-native{width:100%;min-width:0}",
      // 需求 5：两列开关行窄屏回落单列（同样带前缀防被后声明的基础规则覆盖）
      ".qm-set-wrap .qm-set-rowpair{grid-template-columns:1fr;column-gap:0}",
      ".qm-set-schedname{max-width:none}",
      ".qm-set-foot{margin:8px 16px 0;padding:14px 0 16px}",
      "}",
      // ── 作用域切换条 ──
      ".qm-set-scopebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;margin:0 0 12px;border:1px solid var(--app-border-subtle,rgba(127,127,127,.28));border-radius:8px;background:var(--app-bg-secondary,rgba(127,127,127,.05))}",
      ".qm-set-scopebarlabel{font-size:12px;color:var(--app-text-tertiary,#86909c)}",
      ".qm-set-scopeseg{display:inline-flex;border:1px solid var(--app-border-subtle,rgba(127,127,127,.35));border-radius:6px;overflow:hidden}",
      ".qm-set-scopebtn{appearance:none;border:0;background:transparent;color:inherit;font-size:12px;line-height:1;padding:6px 12px;cursor:pointer}",
      ".qm-set-scopebtn + .qm-set-scopebtn{border-left:1px solid var(--app-border-subtle,rgba(127,127,127,.28))}",
      ".qm-set-scopebtn:hover{background:rgba(127,127,127,.12)}",
      ".qm-set-scopebtnon{background:rgba(64,128,255,.16);font-weight:600}",
      ".qm-set-scopebarhint{font-size:12px;color:var(--app-text-tertiary,#86909c);margin-left:auto}",
      ".qm-set-scopenote{margin:0 0 12px;padding:7px 10px;border-radius:7px;font-size:12px;line-height:1.5;color:#a86400;background:rgba(255,170,40,.12);border:1px solid rgba(255,170,40,.34)}",
      // ── 每项作用域标签 ──
      ".qm-set-rowtitle{display:inline-flex;align-items:center;gap:6px}",
      ".qm-set-scopetag{display:inline-block;font-size:11px;line-height:1;padding:2px 5px;border-radius:3px;letter-spacing:.02em;border:1px solid rgba(127,127,127,.36);background:transparent;color:var(--app-text-tertiary,#86909c);white-space:nowrap}",
      ".qm-set-scopesession{border-color:rgba(28,111,208,.45);background:rgba(28,111,208,.1);color:#1c6fd0;font-weight:600}",
      ".qm-set-scopero{border-color:rgba(138,138,138,.3);background:rgba(138,138,138,.08);color:#8a8a8a}",
      ".qm-set-scopeboth{border-color:rgba(28,111,208,.3);background:rgba(28,111,208,.06);color:#3b7dd8}",
      ".qm-set-static{font-size:12px;color:var(--app-text-secondary,#4e5969)}",
      // ── 模板列表行内操作 ──
      ".qm-set-itemspacer{flex:1 1 auto}",
      ".qm-set-mini{font-size:11px;line-height:1;padding:4px 8px;border-radius:5px;cursor:pointer;",
      "border:1px solid var(--app-border-subtle,rgba(127,127,127,.32));background:transparent;",
      "color:var(--app-text-secondary,#4e5969);margin-left:6px}",
      ".qm-set-mini:hover{background:rgba(127,127,127,.1)}",
      ".qm-set-minidis{opacity:.4;cursor:not-allowed}",
      ".qm-set-minidis:hover{background:transparent}",
      // ── 模板编辑器 ──
      ".qm-set-editor{margin-top:14px;padding:12px;border-radius:10px;",
      "border:1px solid var(--app-border-subtle,#f1f5f9);",
      "background:var(--app-fill-subtle,rgba(127,127,127,.05))}",
      ".qm-set-editortitle{font-size:13px;font-weight:600;margin-bottom:8px;color:var(--app-text-primary,#1e293b)}",
      ".qm-set-field{margin-bottom:8px}",
      ".qm-set-fieldlabel{font-size:13px;color:var(--app-text-tertiary,#64748b);margin-bottom:3px}",
      ".qm-set-input,.qm-set-textarea{width:100%;box-sizing:border-box;font:inherit;font-size:12px;",
      "padding:7px 10px;border-radius:8px;border:1px solid transparent;",
      "background:var(--app-bg-elevated,#fff);color:var(--app-text-primary,#1e293b);outline:none;resize:vertical}",
      ".qm-set-input:focus,.qm-set-textarea:focus{border-color:var(--app-accent, #ff7f16)}",
      // 编辑态「名称」输入区（2026-11-28 boss 反馈：时间策略/参数组/通知配置
      // 的编辑态名称输入框边框透明、无标签，看着像静态标题，用户忽略可改名）。
      // 常显浅边框 + 「名称」小标签 + 聚焦高亮，一眼可辨「这里能自定义名称」。
      ".qm-set-namefield{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;flex:1 1 auto;min-width:0}",
      ".qm-set-namefield>label{flex:0 0 auto;font-size:11px;color:var(--app-accent,#3b82f6);font-weight:600}",
      ".qm-set-namefield .qm-set-input{border:1px solid var(--app-border-subtle,#d7dce3);background:var(--app-bg-elevated,#fff)}",
      ".qm-set-namefield .qm-set-input:focus{border-color:var(--app-accent,#3b82f6)}",
      ".qm-set-nameerr{flex:0 0 100%;font-size:11px;line-height:1.4;color:#b3261e}",
      ".qm-set-namefield .qm-set-input.qm-set-input-err{border-color:#b3261e}",
      ".qm-set-editorbtns{display:flex;gap:8px;margin-top:4px}",
      // ── 缓存清理 ──
      ".qm-set-cachehint{font-size:11px;line-height:1.5;color:var(--app-text-tertiary,#86909c);margin:0 0 8px}",
      ".qm-set-cacherow{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;",
      "column-gap:8px;padding:7px 2px;border-bottom:1px dashed var(--app-border-subtle,rgba(127,127,127,.18))}",
      ".qm-set-cacherow:last-child{border-bottom:0}",
      ".qm-set-check{margin-top:2px;cursor:pointer;flex:0 0 auto}",
      ".qm-set-cachetext{min-width:0}",
      ".qm-set-cachename{display:flex;align-items:center;gap:6px;font-size:12px;",
      "color:var(--app-text-primary,#1f2329);flex-wrap:wrap}",
      ".qm-set-cachesize{font-size:11px;color:var(--app-text-tertiary,#86909c)}",
      ".qm-set-tagrisky{color:#b5401f;border-color:rgba(181,64,31,.4);background:rgba(181,64,31,.08)}",
      ".qm-set-cachepick{font-size:11px;color:var(--app-text-tertiary,#86909c);margin-left:4px}",
      ".qm-set-cachesafe{font-size:11px;line-height:1.5;color:var(--app-text-tertiary,#86909c);margin-top:8px}",
      // ── 置灰：不适用当前作用域的项 ──
      ".qm-set-rowlocked{opacity:.5}",
      ".qm-set-rowlocked .qm-set-rowctl{pointer-events:none}",
      ".qm-set-lockhint{font-size:11px;line-height:1;padding:2px 5px;border-radius:3px;color:#8a8a8a;border:1px dashed rgba(138,138,138,.45)}",
      ".qm-set-scopebtndis{opacity:.45;cursor:not-allowed}",
      ".qm-set-scopebtndis:hover{background:transparent}",
      // ── 会话页签 ──
      ".qm-set-sesshead{display:flex;gap:12px;padding:0 2px 6px;border-bottom:1px solid var(--app-border-subtle,rgba(127,127,127,.28));font-size:12px;color:var(--app-text-tertiary,#86909c)}",
      ".qm-set-sesscol1{flex:1 1 auto;min-width:0}",
      ".qm-set-sesscol2{flex:0 0 190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".qm-set-sesslist{margin:2px 0 8px}",
      ".qm-set-sessrow{display:flex;gap:12px;align-items:flex-start;padding:8px 2px;border-bottom:1px solid var(--app-border-subtle,rgba(127,127,127,.16))}",
      ".qm-set-sessid{font-size:13px;color:var(--app-text-primary,#1f2329);word-break:break-all}",
      ".qm-set-sessuuid{font-size:11px;color:var(--app-text-tertiary,#86909c);font-family:ui-monospace,Menlo,Consolas,monospace;word-break:break-all;margin-top:2px}",
      ".qm-set-sessgone{font-size:11px;color:#a86400;margin-top:2px}",
      ".qm-set-sessempty{padding:22px 2px;text-align:center;font-size:13px;color:var(--app-text-tertiary,#86909c)}",
      ".qm-set-sessnote{font-size:11px;line-height:1.5;color:var(--app-text-tertiary,#86909c);margin-top:6px}",
      // ── 页签内分节小标题（作答 / 分析 / 显示）──
      // （分组小标题样式一并移除，见 settingsTabBody 注释）
      // 全局页签的说明条（与橙色警示区分：这是中性的）
      ".qm-set-scopeglobalnote{margin:0 0 10px;padding:7px 10px;border-radius:7px;font-size:12px;line-height:1.5;color:var(--app-text-secondary,#4e5969);background:var(--app-fill-subtle,rgba(127,127,127,.08));border:1px solid var(--app-border-subtle,rgba(127,127,127,.24))}",
      ".qm-set-sesshint{font-size:11px;line-height:1.5;color:var(--app-text-tertiary,#86909c);margin-top:10px}",
      // ── 可交互控件 + 会话覆盖标识 ──
      ".qm-set-ctrldis{opacity:.45;pointer-events:none}",
      ".qm-set-segbtn{display:inline-flex;align-items:center;gap:4px}",
      ".qm-set-selectlive{display:inline-flex;align-items:center;gap:6px;padding:0}",
      // 下拉 = 参考稿 select：灰底、无边框、自绘箭头；悬停/聚焦浮起 + 蓝色光晕
      ".qm-set-native{font:inherit;font-size:13px;line-height:1.4;padding:7px 28px 7px 12px;",
      "border-radius:8px;border:1px solid transparent;",
      "background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-primary,#1e293b);",
      "outline:none;cursor:pointer;transition:all .2s;appearance:none;-webkit-appearance:none;",
      "background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E\");",
      "background-repeat:no-repeat;background-position:right 10px center}",
      ".qm-set-native:hover,.qm-set-native:focus{background-color:var(--app-bg-elevated,#fff);",
      "border-color:var(--app-accent, #ff7f16);box-shadow:0 0 0 3px var(--app-accent-soft, rgba(255,127,22,.1))}",
      // ── 厂商 + 模型双联动 ──
      // 双联动是「包一层的 div」，不像单 <select> 那样本身就是 rowctl 的直接子项：
      // 宽度由内容决定时它会靠左摆，视觉上就没贴右边界（截图里的错位就是这个）。
      // 这里显式撑满父容器、内部右对齐，并允许两个下拉在窄面板里等比收缩，
      // 保证无论面板多宽，整体右边界都跟其他行一致。
      ".qm-set-modelpick{display:flex !important;align-items:center;justify-content:flex-end;",
      "gap:4px;padding:0;border:0 !important;border-radius:0;background:transparent;",
      "flex:1 1 auto;width:100%;max-width:none;min-width:0;",
      "box-sizing:border-box;overflow:hidden}",
      ".qm-set-nativep{flex:1 1 auto;min-width:0;max-width:150px}",
      ".qm-set-nativem{flex:1 1 auto;min-width:0;max-width:170px}",
      ".qm-set-native{max-width:100%;box-sizing:border-box}",
      ".qm-set-native:disabled{opacity:.55;cursor:not-allowed}",
      ".qm-set-picksep{color:var(--app-text-tertiary,#86909c);font-size:11px;flex:0 0 auto}",
      // ── 未保存提示 ──
      ".qm-set-dirty{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#a86400}",
      ".qm-set-dirtydot{width:6px;height:6px;border-radius:50%;background:#ff9d00}",
      // 底部保存条 = 参考稿 modal-footer：左提示右按钮，上方浅分隔线；固定不滚动
      ".qm-set-foot{flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:10px;",
      "margin:8px 28px 0;padding:20px 0;border-top:1px solid var(--app-border-subtle,#f1f5f9)}",
      ".qm-set-footleft{display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 auto}",
      ".qm-set-footbtns{display:flex;align-items:center;gap:12px;flex:0 0 auto}",
      ".qm-set-scopetarget{font-size:12px;color:var(--app-text-tertiary,#64748b)}",
      ".qm-set-saveMsg{margin:4px 28px 10px;padding:8px 12px;border-radius:8px;font-size:12px;line-height:1.5;color:#1a6b3c;background:rgba(52,168,83,.1);border:1px solid rgba(52,168,83,.3)}",
      // 并发覆盖提示（2026-11-13 需求 2）：橙色警示，与绿色「已保存」区分。
      // 不阻断保存、不弹窗 —— 用户裁定只做页面标注。
      ".qm-set-conflict{margin:4px 28px 10px;padding:8px 12px;border-radius:8px;",
      "font-size:12px;line-height:1.5;color:#a86400;background:rgba(255,170,40,.12);",
      "border:1px solid rgba(255,170,40,.34)}",
      ".qm-set-badgeon{background:var(--app-accent-soft, rgba(255,127,22,.12));color:var(--app-accent, #ff7f16);font-weight:500}",
      ".qm-set-badgeglobal{background:rgba(127,127,127,.12);color:var(--app-text-tertiary,#6b7280);font-weight:500}",
      ".qm-set-fallbackclose{position:absolute;top:8px;right:10px;width:24px;height:24px;line-height:1;border:0;border-radius:6px;background:transparent;color:inherit;font-size:13px;cursor:pointer;opacity:.6}",
      ".qm-set-fallbackclose:hover{opacity:1;background:rgba(127,127,127,.14)}",
      ".qm-set-fallback{position:fixed}",
      ".qm-set-tabbody{display:flex;flex-direction:column;gap:2px;padding:0 28px}",
      // ── 挂起清理页签（2026-11-15）────────────────────────────────
      // 表格用和 .qm-set-row 同一套「固定网格」思路：列宽固定，行与行才对得齐。
      ".qm-set-stalehead{display:flex;flex-direction:column;gap:10px;padding:4px 0 12px}",
      // 设置行：**必须复用 .qm-set-row 的网格与字号基准**，不能借表格行类。
      // 2026-11-15 用户报「挂起超时自动释放：这个文字与整体文字不一致」——
      // 根因是我最初把这一行写成 `.qm-set-stalerow`（4 列 1fr/190/96/132px
      // 的表格网格），标签被塞进第一列 `minmax(0,1fr)` 的窄格子里被迫换行，
      // 同时没有继承任何字号（浏览器默认 16px），于是又大又折行，与同行
      // 12px 的下拉框、下方 12px 的说明文字都不一致。
      // 修法：改用 `.qm-set-row`（label 弹性列 + 控件右对齐 auto 列，
      // 标签 14px/500、说明 12px），与本页其它设置项完全同构。
      ".qm-set-stalerowset{margin:0}",
      // 下拉宽度收窄：全局配置页的 `.qm-set-input{width:100%}` 是为整行输入框
      // 设计的，放在 auto 列里会把控件列撑到整行，破坏右对齐竖线。
      ".qm-set-stalerowset .qm-set-rowctl select{width:auto;min-width:150px}",
      ".qm-set-stalehint{font-size:12px;line-height:1.6;",
      "color:var(--app-text-secondary,#64748b)}",
      ".qm-set-stalebtns{display:flex;gap:8px;align-items:center}",
      ".qm-set-stalemsg{font-size:12px;line-height:1.5;padding:8px 12px;border-radius:8px;",
      "margin:0 0 10px;word-break:break-all}",
      ".qm-set-stalemsg[data-qm-stale-msg=ok]{background:#ecfdf5;color:#047857}",
      ".qm-set-stalemsg[data-qm-stale-msg=warn]{background:#fffbeb;color:#b45309}",
      ".qm-set-stalemsg[data-qm-stale-msg=error]{background:#fef2f2;color:#b91c1c}",
      ".qm-set-stalemsg[data-qm-stale-msg=info]{background:var(--app-fill-subtle,#f8fafc);",
      "color:var(--app-text-secondary,#64748b)}",
      ".qm-set-staleempty{font-size:12px;padding:24px 0;text-align:center;",
      "color:var(--app-text-tertiary,#94a3b8)}",
      // 分区标题（2026-11-18 性质二分）：阻塞/残留两区各自一条标题行，
      // 标题加重、说明弱化，与表格的 11~12px 字号体系保持一致。
      ".qm-set-stalesect{display:flex;align-items:baseline;gap:8px;padding:14px 0 6px}",
      ".qm-set-stalesecttitle{font-size:12px;font-weight:600;",
      "color:var(--app-text-primary,#1e293b);white-space:nowrap}",
      ".qm-set-stalesecthint{font-size:11px;line-height:1.5;",
      "color:var(--app-text-tertiary,#94a3b8);min-width:0}",
      // ── 扫描结果卡片（2026-11-19 boss 反馈：表格太拥挤、信息展示不全）──
      // 表格 4 列固定宽（190/96/132px）+ nowrap/ellipsis，标题与会话 ID
      // 都被截断。改为卡片：标题完整换行、会话/问卷 ID 完整展示（可复制）、
      // 每条独占一张卡；性质用左侧色条区分（阻塞红 / 残留灰）。
      ".qm-set-stalecards{display:flex;flex-direction:column;gap:8px;padding:6px 0 2px}",
      ".qm-set-stalecard{border:1px solid var(--app-border,#e5e7eb);border-radius:10px;",
      "background:var(--app-bg-secondary,#fff);padding:10px 12px;",
      "display:flex;flex-direction:column;gap:8px}",
      ".qm-set-stalecard[data-qm-stale-nature=blocking]{border-left:3px solid #ef4444}",
      ".qm-set-stalecard[data-qm-stale-nature=residual]{border-left:3px solid #94a3b8}",
      ".qm-set-stalecardhead{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap}",
      ".qm-set-stalecardtitle{font-size:13px;font-weight:600;line-height:1.45;",
      "color:var(--app-text-primary,#1e293b);flex:1 1 auto;min-width:0;",
      "word-break:break-word}",
      ".qm-set-staletag{font-size:11px;line-height:1;padding:3px 6px;border-radius:4px;",
      "background:#fef3c7;color:#b45309;flex:0 0 auto;white-space:nowrap}",
      ".qm-set-stalecardmeta{display:flex;flex-direction:column;gap:3px;",
      "font-size:11px;line-height:1.5;color:var(--app-text-secondary,#64748b)}",
      ".qm-set-stalemetaitem{display:flex;gap:8px;align-items:baseline;min-width:0}",
      ".qm-set-stalemetalabel{flex:0 0 62px;color:var(--app-text-tertiary,#94a3b8)}",
      ".qm-set-stalemetavalue{flex:1 1 auto;min-width:0;word-break:break-all;",
      "color:var(--app-text-primary,#1e293b)}",
      ".qm-set-stalecardfoot{display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap}",
      // 分页条（2026-11-15）：与表格同宽、右对齐信息文字，
      // 上下留白与 .qm-set-row 的密度口径一致，避免页面突然变松。
      ".qm-set-stalepager{display:flex;align-items:center;justify-content:flex-end;",
      "gap:10px;padding:12px 0 4px;font-size:11px}",
      ".qm-set-stalepageinfo{color:var(--app-text-tertiary,#94a3b8);white-space:nowrap}",
      // ── 行布局：固定网格，彻底消除「控件宽度不同 → 每行错位」──
      // label 列弹性、控件列右对齐；行距与分隔线对齐参考稿（实线浅分隔）。
      ".qm-set-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;",
      // 行密度（2026-11-13 用户反馈「内容不多但界面过于宽松，占据很大空间」）：
      // padding 22px→13px，实测每行 85px→65px，一屏能多看 1~2 行；
      // 标签 14px + 说明 12px 的行内呼吸感未动，观感仍"舒适"不"拥挤"。
      "column-gap:20px;padding:13px 0;",
      "border-bottom:1px solid var(--app-border-subtle,#f1f5f9)}",
      ".qm-set-row:last-child{border-bottom:0}",
      ".qm-set-rowlabel{display:flex;flex-direction:column;gap:4px;font-size:13px;",
      "font-weight:500;min-width:0;color:var(--app-text-primary,#1e293b)}",
      ".qm-set-rownote{font-size:12px;font-weight:400;color:var(--app-text-tertiary,#64748b);line-height:1.5}",
      // 控件列定宽右对齐：无论里面是开关还是下拉，右边界都落在同一条竖线上。
      ".qm-set-rowctl{display:flex;align-items:center;justify-content:flex-end;",
      "min-width:180px;flex-shrink:0}",
      // setRow 的第 8 个参数 wide=true 时给容器加这个类：内容需要整行宽度
      // 右对齐（双联动下拉），此时不能被 min-width 限制住。
      ".qm-set-rowctlwide{flex:1 1 auto;min-width:0;justify-content:flex-end}",

      // ── 整行块布局（2026-11-14 用户报「UI 怎么变成这样了」）─────────
      // 症状：左侧标签「人工模式提醒频道」被挤成竖排（每字一行），
      // 中间一段失败文案拉成一条长线，面板被撑满还留大片空白。
      // 根因：.qm-set-row 是 grid `minmax(0,1fr) auto`，auto 列按**内容
      // max-content** 定宽。通知频道行右侧那段中文失败原因很长，把 auto 列
      // 撑到极宽，1fr 的标签列被压到只剩几像素 → 每字一行。
      // 修法：长内容行改用单列块布局（标签在上、控件独占下方整行），
      // 从结构上消除「右列撑爆左列」的可能，而不是靠调宽度碰运气。
      ".qm-set-rowblock{grid-template-columns:minmax(0,1fr);row-gap:6px;align-items:start}",
      ".qm-set-rowblock .qm-set-rowctl{min-width:0;flex:1 1 auto;justify-content:flex-start;",
      "flex-wrap:wrap;overflow-wrap:anywhere;word-break:break-word}",

      // 分段选择 = 参考稿 radio-group：灰底圆角容器 + 白色激活块（蓝字）
      ".qm-set-seg{display:inline-flex;border:0;border-radius:10px;overflow:hidden;",
      "background:var(--app-fill-subtle,#f8fafc);padding:4px;gap:2px}",
      ".qm-set-segbtn{background:transparent;border:0;cursor:pointer;font-size:13px;padding:6px 14px;",
      "border-radius:8px;color:var(--app-text-secondary,#64748b);",
      "border-right:0;transition:all .2s}",
      ".qm-set-segbtn:last-child{border-right:0}",
      ".qm-set-segon{background:var(--app-bg-elevated,#fff);",
      "color:var(--app-accent, #ff7f16);font-weight:500;box-shadow:0 2px 4px rgba(0,0,0,.04)}",
      // 开关 = 参考稿 iOS 风格（放大到 42x24，激活蓝）
      ".qm-set-switch{width:44px;height:24px;border-radius:24px;cursor:pointer;position:relative;",
      "background:var(--app-fill-strong,#cbd5e1);transition:background .2s;flex-shrink:0}",
      ".qm-set-switch-on{background:var(--app-accent, #ff7f16)}",
      ".qm-set-knob{position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;",
      "background:#fff;transition:left .2s;box-shadow:0 2px 4px rgba(0,0,0,.12)}",
      ".qm-set-switch-on .qm-set-knob{left:22px}",
      // 容器本身不画边框：真正的控件（<select> / 胶囊）自己带底色。
      // justify-content:flex-end 必须有：容器有 min-width:150px，而内部的
      // <select> 通常只有 ~120px，inline-flex 默认从左侧排布 → 选择框停在容器
      // 左边、右侧留出一段空白，视觉上就是「这一行没贴右」。
      ".qm-set-select{display:inline-flex;align-items:center;justify-content:flex-end;",
      "gap:6px;cursor:pointer;font-size:12px;",
      "border:0;background:transparent;padding:0;color:var(--app-text-primary,#1e293b);",
      "max-width:100%;min-width:150px;box-sizing:border-box}",
      // 只读展示态（无 <select>）由容器承担灰底，且文本左对齐更自然。
      ".qm-set-select:not(.qm-set-selectlive){border:1px solid transparent;",
      "border-radius:8px;padding:7px 12px;justify-content:flex-start;",
      "background:var(--app-fill-subtle,#f8fafc)}",
      ".qm-set-selecttext{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".qm-set-selectarrow{color:var(--app-text-tertiary,#64748b);font-size:13px}",
      ".qm-set-list{display:flex;flex-direction:column;gap:10px}",
      // 模板卡 = 参考稿 prompt-card：浅边框圆角卡，悬停轻微浮起
      ".qm-set-item{border:1px solid var(--app-border-subtle,#f1f5f9);",
      "border-radius:10px;padding:14px 16px;transition:all .2s;background:var(--app-bg-elevated,#fff)}",
      ".qm-set-item:hover{border-color:var(--app-border-strong,#cbd5e1);",
      "box-shadow:0 4px 12px rgba(0,0,0,.03)}",
      ".qm-set-itemhead{display:flex;align-items:center;gap:8px;margin-bottom:6px}",
      ".qm-set-itemname{font-size:13px;font-weight:600;color:var(--app-text-primary,#1e293b)}",
      ".qm-set-tag{font-size:11px;padding:2px 8px;border-radius:6px;",
      "background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-secondary,#64748b)}",
      ".qm-set-tagbuiltin{background:var(--app-fill-subtle,rgba(127,127,127,0.24))}",
      // 模板卡预览 = 参考稿 prompt-preview：最多两行，超出省略
      ".qm-set-itemdesc{font-size:13px;line-height:1.6;color:var(--app-text-tertiary,#64748b);",
      "display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}",
      ".qm-set-toolbar{display:flex;gap:8px;margin-top:14px}",
      // 通用按钮 = 参考稿 .btn：灰底无边框圆角 8；主按钮见下方复合选择器
      ".qm-set-btn{font-size:13px;padding:9px 22px;height:auto;cursor:pointer;border-radius:8px;",
      "border:0;background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-primary,#1e293b);",
      "transition:all .2s}",
      ".qm-set-btn:hover{background:var(--app-fill-strong,#e2e8f0)}",
      // 保存按钮 = 参考稿 .btn-save：蓝底白字 + 蓝色柔光，hover 加深。
      // 必须用复合选择器且声明在 .qm-set-btn 之后：两条同特异性规则按顺序
      // 覆盖，否则通用按钮的灰底会压过这里的蓝底（用户报「保存按钮不高亮」的根因）。
      ".qm-set-btn.qm-set-btnprimary{background:var(--app-accent, #ff7f16);color:#fff;",
      "box-shadow:0 4px 12px var(--app-accent-soft, rgba(255,127,22,.2))}",
      ".qm-set-btn.qm-set-btnprimary:hover{background:#2563eb}",
      ".qm-set-btn.qm-set-btnprimary:disabled{opacity:.45}",
      // 新建模板按钮 = 参考稿 btn-new-template：虚线边框，悬停转蓝
      ".qm-set-btnnew{border:1px dashed var(--app-border-strong,#cbd5e1);",
      "background:var(--app-bg-elevated,#fff)}",
      ".qm-set-btnnew:hover{border-color:var(--app-accent, #ff7f16);color:var(--app-accent, #ff7f16);",
      "background:var(--app-accent-soft, rgba(255,127,22,.06))}",
      ".qm-set-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;",
      "color:var(--app-text-secondary,#4e5969)}",
      // ── 时段调度页签（US-007，纯 UI 占位）──
      // 说明块：浅底圆角，与 .qm-set-scopeglobalnote 同族但更完整
      ".qm-set-schednote{font-size:12px;line-height:1.7;color:var(--app-text-secondary,#64748b);",
      "background:var(--app-fill-subtle,#f8fafc);border:1px solid var(--app-border-subtle,#f1f5f9);",
      "border-radius:10px;padding:10px 14px;margin:4px 0 12px}",
      ".qm-set-schednotetitle{font-weight:600;color:var(--app-text-primary,#1e293b)}",
      ".qm-set-schednotedemo{margin-top:4px;font-size:11px;color:var(--app-text-tertiary,#94a3b8)}",
      // 时段卡列表：纵向排列（与 .qm-set-stalecards 同构）
      ".qm-set-schedlist{display:flex;flex-direction:column;gap:10px}",
      // 时段卡 = demo v5 形态：白底、圆角 10、--app-border 边框
      ".qm-set-schedcard{border:1px solid var(--app-border,#e5e7eb);border-radius:10px;",
      "background:var(--app-bg-elevated,#fff);padding:12px 14px;",
      "display:flex;flex-direction:column;gap:10px}",
      ".qm-set-schedhead{display:flex;align-items:center;gap:8px}",
      ".qm-set-schedname{flex:1 1 auto;min-width:0;max-width:260px}",
      ".qm-set-scheddel{flex:0 0 auto;font-size:12px;line-height:1;padding:5px 10px;",
      "border-radius:6px;border:1px solid var(--app-border-subtle,#f1f5f9);",
      "background:transparent;cursor:pointer;color:var(--app-text-secondary,#64748b);",
      "transition:all .15s}",
      ".qm-set-scheddel:hover{color:#d93025;border-color:#f3c2bd;",
      "background:rgba(217,48,37,.06)}",
      // 备份页（2026-11-25 boss 反馈）：提示压一行；备份卡直接复用
      // 时间策略的 .qm-set-tscard/.qm-set-tsbtn 样式（不再另造一套）；
      // 三个操作按钮放到列表底部，复用虚线 .qm-set-btnnew 省空间。
      ".qm-set-baknote{display:flex;align-items:baseline;gap:8px;",
      "min-width:0;margin-bottom:10px}",
      ".qm-set-baknotetitle{flex:none;font-size:12px;font-weight:600;",
      "color:var(--app-text-primary,#1e293b)}",
      ".qm-set-baknotedesc{flex:1 1 auto;min-width:0;font-size:12px;",
      "color:var(--app-text-tertiary,#94a3b8);line-height:1.6;",
      "white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".qm-set-bakmeta{font-size:12px;color:var(--app-text-tertiary,#94a3b8);",
      "line-height:1.5;margin:5px 0 0 26px}",
      ".qm-set-bakacts{display:flex;align-items:center;gap:8px;",
      "flex-wrap:wrap;margin-top:10px}",
      // 卡内字段网格：两列；窄屏（640px media 块）改单列
      ".qm-set-schedgrid{display:grid;grid-template-columns:1fr 1fr;gap:10px 14px}",
      // 需求 5（2026-11-24）：默认参数页「携带上下文 / 并行分析各题」一行两列。
      // 子行仍用 .qm-set-row 结构（scope 标记/锁定态不丢），外层只负责分栏。
      ".qm-set-rowpair{display:grid;grid-template-columns:1fr 1fr;column-gap:18px;",
      "align-items:start}",
      // 2026-11-25 boss 反馈：pair 内两个开关行的说明文字空间明明够，却被
      // 强制折行。根因 = 通用 .qm-set-rowctl 的 min-width:180px（为右对齐
      // 下拉/输入留位），开关根本用不到这么宽，把 label 列挤到约 100px。
      // 这里在 pair 作用域内取消该下限、让控件列按内容收缩（开关 ~40px），
      // label 列随之变宽，说明文字即可单行显示。
      ".qm-set-rowpair .qm-set-rowctl{min-width:0;flex-shrink:0}",
      ".qm-set-rowpair .qm-set-rowlabel{flex:1 1 auto}",
      ".qm-set-rowpair .qm-set-rownote{white-space:nowrap}",
      ".qm-set-schedfield{display:flex;flex-direction:column;gap:4px;min-width:0}",
      ".qm-set-schedfieldlabel{font-size:13px;color:var(--app-text-tertiary,#94a3b8)}",
      ".qm-set-schedfield .qm-set-native,.qm-set-schedfield .qm-set-input{",
      "width:100%;max-width:none;box-sizing:border-box}",
      // 起止时间行：原生 time 输入，样式对齐 .qm-set-native 口径
      ".qm-set-schedtime{display:flex;align-items:center;gap:6px}",
      ".qm-set-schedtimesep{color:var(--app-text-tertiary,#94a3b8);font-size:12px;flex:0 0 auto}",
      ".qm-set-schedtime input[type=time]{font:inherit;font-size:13px;line-height:1.4;",
      "padding:7px 10px;border-radius:8px;border:1px solid transparent;",
      "background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-primary,#1e293b);",
      "outline:none;min-width:0;box-sizing:border-box;transition:all .2s}",
      ".qm-set-schedtime input[type=time]:focus{background:var(--app-bg-elevated,#fff);",
      "border-color:var(--app-accent, #ff7f16);box-shadow:0 0 0 3px var(--app-accent-soft, rgba(255,127,22,.1))}",
      ".qm-set-schedadd{align-self:flex-start;margin-top:2px}",
      // ══════════════════════════════════════════════════════════════
      // 统一配置 · 时间策略（US-024，2026-11-23 架构重构）
      //
      // 按 boss 定稿的设计稿 demo/统一配置-时间策略-demo-v3.html 实现。
      // 类名统一 qm-set-ts* 前缀，与既有 qm-set-sched*（US-007 演示版）
      // 并存不冲突 —— 后者在 schedule 页签被本次实现替换，但 styles
      // 保留不删（回退时仍可用，且删样式属额外风险）。
      //
      // 配色全部走 CSS 变量（var(--app-accent) 系列），与插件其它区域同源；
      // 圆角/间距与 qm-set-* 同族。
      // ══════════════════════════════════════════════════════════════
      // 「此刻生效」横条：一眼看出当前按哪条策略在跑
      ".qm-set-nowbar{display:flex;align-items:center;gap:8px;font-size:12px;",
      "line-height:1.6;padding:9px 13px;border-radius:9px;margin:0 0 12px;",
      "background:var(--app-accent-soft, rgba(255,127,22,.06));border:1px solid var(--app-accent-soft, rgba(255,127,22,.22));",
      "color:var(--app-text-secondary,#64748b)}",
      ".qm-set-nowbar.fallback{background:var(--app-fill-subtle,#f8fafc);",
      "border-color:var(--app-border-subtle,#f1f5f9)}",
      ".qm-set-nowbar b{color:var(--app-accent-text, #ff7f16);font-weight:600}",
      ".qm-set-nowbar.fallback b{color:var(--app-text-primary,#1e293b)}",
      // 策略卡
      ".qm-set-tslist{display:flex;flex-direction:column;gap:10px}",
      ".qm-set-tscard{position:relative;background:var(--app-bg-elevated,#fff);",
      "border:1px solid var(--app-border,#e5e7eb);border-radius:10px;",
      "padding:11px 13px 11px 15px;transition:border-color .15s,background .15s,box-shadow .15s}",
      // 左侧状态条：命中时亮蓝，普通态透明，hover 时显灰
      ".qm-set-tscard::before{content:'';position:absolute;left:0;top:10px;bottom:10px;",
      "width:3px;border-radius:0 2px 2px 0;background:transparent;transition:background .15s}",
      ".qm-set-tscard:hover{border-color:var(--app-border-strong,#cbd5e1);",
      "box-shadow:0 2px 8px rgba(0,0,0,.06)}",
      ".qm-set-tscard:hover::before{background:var(--app-border-strong,#cbd5e1)}",
      ".qm-set-tscard.qm-set-tshit{border-color:var(--app-accent-soft, rgba(255,127,22,.5));",
      "background:var(--app-accent-soft, rgba(255,127,22,.045))}",
      ".qm-set-tscard.qm-set-tshit::before{background:var(--app-accent, #ff7f16)}",
      ".qm-set-tscard.qm-set-tshit:hover{border-color:var(--app-accent, #ff7f16)}",
      ".qm-set-tscard.qm-set-tsedit{border-color:var(--app-accent, #ff7f16);",
      "box-shadow:0 0 0 3px var(--app-accent-soft, rgba(255,127,22,.12))}",
      ".qm-set-tscard.qm-set-tsedit::before{background:var(--app-accent, #ff7f16)}",
      // 卡片顶行：序号 / 名称 / 生效徽标 / 时段 / 弹性空隙 / 操作
      ".qm-set-tstop{display:flex;align-items:center;gap:8px;min-width:0}",
      ".qm-set-tsidx{flex:none;width:18px;height:18px;border-radius:5px;",
      "background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-tertiary,#94a3b8);",
      "font-size:11px;display:flex;align-items:center;justify-content:center;",
      "font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
      ".qm-set-tscard.qm-set-tshit .qm-set-tsidx{background:var(--app-accent, #ff7f16);color:#fff;font-weight:700}",
      ".qm-set-tsname{font-size:13px;font-weight:600;color:var(--app-text-primary,#1e293b);",
      "flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".qm-set-tsbadge{flex:none;font-size:11px;line-height:1.6;padding:0 7px;",
      "border-radius:4px;background:var(--app-accent, #ff7f16);color:#fff;font-weight:600}",
      // 暂停态（2026-11-30）：灰蓝配色，区别于生效中的橙色
      ".qm-set-tscard.qm-set-tspaused{border-color:#94a3b8;background:var(--app-fill-subtle,#f8fafc)}",
      ".qm-set-tspausedbadge{background:#64748b!important}",
      ".qm-set-tscountdown{flex:none;font-size:12px;font-weight:600;color:#64748b;",
      "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 7px;",
      "border-radius:5px;background:#eef2f7;border:1px solid #dbe3ec;white-space:nowrap}",
      // 暂停按钮「未暂停」态不再给专属高亮——回落基础按钮样式（与旁边编辑/
      // 删除按钮同视觉权重）。只有真正进入暂停态时才由 .qm-set-tsresume 高亮。
      // 修复 2026-11-30 boss 反馈：未选择时暂停按钮比旁边更亮，误导为已选中。
      ".qm-set-tsbtn.qm-set-tsresume{color:#059669;border-color:#a7f3d0;background:#ecfdf5}",
      ".qm-set-tsbtn.qm-set-tsresume:hover{color:#047857;border-color:#6ee7b7;background:#d1fae5}",
      // 时段：等宽字体 + nowrap。nowrap 必须有，否则「22:00 → 08:00 次日」
      // 会折成两行，卡高跳动、时段读起来断裂。
      ".qm-set-tstime{flex:none;font-size:12px;color:var(--app-text-secondary,#64748b);",
      "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;",
      "padding:1px 8px;border-radius:5px;background:var(--app-fill-subtle,#f8fafc);",
      "border:1px solid var(--app-border-subtle,#f1f5f9)}",
      ".qm-set-tscard.qm-set-tshit .qm-set-tstime{color:var(--app-accent-text, #ff7f16);",
      "border-color:var(--app-accent-soft, rgba(255,127,22,.28));background:var(--app-accent-soft, rgba(255,127,22,.08))}",
      ".qm-set-tstime .nt{font-size:11px;color:var(--app-text-tertiary,#94a3b8);margin-left:3px}",
      ".qm-set-tssp{flex:1;min-width:4px}",
      // 操作按钮：常显边框（boss 定案⑤：一眼可辨「可编辑」）
      ".qm-set-tsacts{display:flex;align-items:center;gap:6px;flex:none}",
      ".qm-set-tsbtn{font-size:13px;line-height:1;padding:5px 9px;border-radius:6px;",
      "border:1px solid var(--app-border,#e5e7eb);background:transparent;cursor:pointer;",
      "color:var(--app-text-secondary,#64748b);transition:all .15s;white-space:nowrap}",
      ".qm-set-tsbtn:hover{color:var(--app-accent-text, #ff7f16);border-color:var(--app-accent-soft, rgba(255,127,22,.45));",
      "background:var(--app-accent-soft, rgba(255,127,22,.06))}",
      ".qm-set-tsbtn.qm-set-tsdel:hover{color:#d93025;border-color:#f3c2bd;",
      "background:rgba(217,48,37,.06)}",
      // 引用行 + 参数胶囊
      ".qm-set-tsrefs{margin-top:7px;font-size:11px;color:var(--app-text-secondary,#64748b);",
      "display:flex;align-items:center;gap:5px;flex-wrap:wrap}",
      ".qm-set-tsrefs .v{color:var(--app-text-tertiary,#94a3b8)}",
      ".qm-set-tsrefs .sep{color:var(--app-text-quaternary,#cbd5e1)}",
      ".qm-set-tschips{margin-top:7px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
      ".qm-set-tschip{font-size:11px;line-height:1.7;padding:0 7px;border-radius:4px;",
      "background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-secondary,#64748b);",
      "border:1px solid var(--app-border-subtle,#f1f5f9);white-space:nowrap}",
      ".qm-set-tschip.mode{color:var(--app-accent-text, #ff7f16);background:var(--app-accent-soft, rgba(255,127,22,.08));",
      "border-color:var(--app-accent-soft, rgba(255,127,22,.22));font-weight:600}",
      // 布尔参数在展示态用小开关表达（boss 定案②：不用删除线）
      ".qm-set-tssw{display:inline-flex;align-items:center;gap:4px;font-size:11px;",
      "color:var(--app-text-tertiary,#94a3b8);white-space:nowrap}",
      ".qm-set-tssw .mini{width:16px;height:9px;border-radius:5px;",
      "background:var(--app-border,#e5e7eb);position:relative;transition:background .15s}",
      ".qm-set-tssw .mini::after{content:'';position:absolute;top:1px;left:1px;",
      "width:7px;height:7px;border-radius:50%;background:#fff;transition:left .15s}",
      ".qm-set-tssw.on .mini{background:var(--app-accent, #ff7f16)}",
      ".qm-set-tssw.on .mini::after{left:8px}",
      ".qm-set-tssw.on{color:var(--app-accent-text, #ff7f16)}",
      // 编辑态表单：两列网格，窄屏（640px media）改单列
      ".qm-set-tsform{margin-top:10px;display:grid;grid-template-columns:1fr 1fr;",
      "gap:10px 14px;padding-top:10px;border-top:1px solid var(--app-border-subtle,#f1f5f9)}",
      ".qm-set-tsf{display:flex;flex-direction:column;gap:4px;min-width:0}",
      ".qm-set-tsf.full{grid-column:1 / -1}",
      ".qm-set-tsf label{font-size:13px;color:var(--app-text-tertiary,#94a3b8);",
      "display:flex;align-items:center;gap:5px}",
      ".qm-set-tsf label .tag{font-size:11px;padding:0 4px;border-radius:3px;",
      "background:var(--app-accent-soft, rgba(255,127,22,.1));color:var(--app-accent-text, #ff7f16);line-height:1.6}",
      ".qm-set-tsf .fc{display:flex;align-items:center;gap:6px;min-width:0}",
      ".qm-set-tsf .fc>*{min-width:0}",
      ".qm-set-tsf .fc input[type=text],.qm-set-tsf .fc select{",
      "font:inherit;font-size:13px;line-height:1.4;padding:7px 10px;border-radius:8px;",
      "border:1px solid var(--app-border,#e5e7eb);background:var(--app-bg-elevated,#fff);",
      "color:var(--app-text-primary,#1e293b);outline:none;box-sizing:border-box;width:100%;",
      "transition:border-color .15s,box-shadow .15s}",
      ".qm-set-tsf .fc input[type=text]:focus,.qm-set-tsf .fc select:focus{",
      "border-color:var(--app-accent, #ff7f16);box-shadow:0 0 0 3px var(--app-accent-soft, rgba(255,127,22,.1))}",
      ".qm-set-tsf .fc input[type=time]{font:inherit;font-size:13px;line-height:1.4;",
      "padding:7px 10px;border-radius:8px;border:1px solid var(--app-border,#e5e7eb);",
      "background:var(--app-bg-elevated,#fff);color:var(--app-text-primary,#1e293b);",
      "outline:none;box-sizing:border-box;flex:1 1 0;min-width:0;transition:border-color .15s}",
      ".qm-set-tsf .fc input[type=time]:focus{border-color:var(--app-accent, #ff7f16);",
      "box-shadow:0 0 0 3px var(--app-accent-soft, rgba(255,127,22,.1))}",
      ".qm-set-tsdash{flex:none;color:var(--app-text-tertiary,#94a3b8);font-size:12px}",
      // 编辑态底栏
      ".qm-set-tsfoot{margin-top:10px;display:flex;align-items:center;gap:8px}",
      ".qm-set-tsfoot .note{flex:1;min-width:0;font-size:12px;",
      "color:var(--app-text-tertiary,#94a3b8);line-height:1.5}",
      // 空态
      ".qm-set-tsempty{text-align:center;padding:26px 16px;color:var(--app-text-secondary,#64748b);",
      "font-size:12px;line-height:1.9}",
      ".qm-set-tsempty b{display:block;font-size:13px;color:var(--app-text-primary,#1e293b);",
      "margin-bottom:4px}",
      // 运行参数的内嵌分类页签（2026-11-26 boss 定稿：共享边框 + 选中高亮的卡片页签）
      // 相邻卡片共享边框连成一体（gap=0，负 margin 吃掉重叠边框），收紧间距减少浪费。
      ".qm-set-subtabs{display:flex;gap:0;overflow-x:auto;margin:0 0 10px;",
      "scrollbar-width:none;padding-bottom:0;border-radius:8px;",
      "border:1px solid var(--app-border,#e5e7eb);width:fit-content;max-width:100%}",
      ".qm-set-subtabs::-webkit-scrollbar{width:0;height:0;display:none}",
      ".qm-set-subtab{background:transparent;border:0;border-right:1px solid var(--app-border,#e5e7eb);",
      "cursor:pointer;font-size:12px;line-height:1;padding:7px 12px;",
      "color:var(--app-text-secondary,#64748b);white-space:nowrap;flex:0 0 auto;",
      "transition:all .15s}",
      ".qm-set-subtab:last-child{border-right:0}",
      ".qm-set-subtab:hover{color:var(--app-text-primary,#1e293b);",
      "background:var(--app-bg-hover,rgba(0,0,0,.04))}",
      // 选中态高亮：品牌色底 + 白字，共享边框下相邻卡片连体
      ".qm-set-subtabon,.qm-set-subtabon:hover{background:var(--app-accent, #ff7f16);",
      "color:#fff;font-weight:500}",
      ".qm-set-subtab .n{font-size:11px;margin-left:4px;opacity:.75}",
      // 参数组 / 通知配置卡（可复用 .qm-set-tscard 的形态）
      ".qm-set-pmcard{background:var(--app-bg-elevated,#fff);",
      "border:1px solid var(--app-border,#e5e7eb);border-radius:10px;padding:11px 13px}",
      ".qm-set-pmcard.readonly{background:var(--app-fill-subtle,#f8fafc)}",
      ".qm-set-pmhead{display:flex;align-items:center;gap:8px;margin-bottom:9px}",
      ".qm-set-pmname{font-size:13px;font-weight:600;color:var(--app-text-primary,#1e293b)}",
      ".qm-set-pmused{font-size:11px;padding:0 6px;border-radius:4px;line-height:1.7;",
      "background:var(--app-fill-subtle,#f8fafc);color:var(--app-text-tertiary,#94a3b8);",
      "border:1px solid var(--app-border-subtle,#f1f5f9)}",
      ".qm-set-pmused.builtin{background:var(--app-accent-soft, rgba(255,127,22,.08));color:var(--app-accent-text, #ff7f16);",
      "border-color:var(--app-accent-soft, rgba(255,127,22,.22))}",
      // 参数网格：一行两列（boss 定案⑥：默认参数卡 598px → 398px）
      ".qm-set-pgrid{display:grid;grid-template-columns:1fr 1fr;gap:9px 14px}",
      ".qm-set-pitem{display:flex;flex-direction:column;gap:3px;min-width:0}",
      ".qm-set-pitem.full{grid-column:1 / -1}",
      ".qm-set-pitem.inline{flex-direction:row;align-items:center;justify-content:space-between}",
      ".qm-set-pitem label{font-size:13px;color:var(--app-text-tertiary,#94a3b8)}",
      ".qm-set-pitem select,.qm-set-pitem input{font:inherit;font-size:12px;line-height:1.4;",
      "padding:6px 9px;border-radius:7px;border:1px solid var(--app-border,#e5e7eb);",
      "background:var(--app-bg-elevated,#fff);color:var(--app-text-primary,#1e293b);",
      "outline:none;box-sizing:border-box;width:100%;transition:border-color .15s}",
      ".qm-set-pitem select:focus,.qm-set-pitem input:focus{border-color:var(--app-accent, #ff7f16);",
      "box-shadow:0 0 0 3px var(--app-accent-soft, rgba(255,127,22,.1))}",
      ".qm-set-pmadd{align-self:flex-start;margin-top:10px}",
      // 策略库列表容器
      ".qm-set-pmlist{display:flex;flex-direction:column;gap:10px}",
      // 窄屏：策略卡/参数网格/表单全部改单列（桌面不变）
      "@media (max-width:640px){",
      ".qm-set-tsform{grid-template-columns:1fr}",
      ".qm-set-pgrid{grid-template-columns:1fr}",
      ".qm-set-tstop{flex-wrap:wrap}",
      ".qm-set-tstime{order:5}",
      ".qm-set-tsacts{order:6;margin-left:auto}",
      "}",
      // ── 自定义 API 通知卡（US-008，纯 UI 占位）──
      // 卡容器/网格/字段复用 .qm-set-sched*（demo v5 同一卡形态），
      // 这里只补 API 卡特有元素：标题徽标 / 启用开关 / 测试按钮。
      ".qm-set-apicard{margin-top:14px}",
      ".qm-set-apititle{font-size:13px;font-weight:600;color:var(--app-text-primary,#1e293b);",
      "display:inline-flex;align-items:center}",
      // 「新增渠道」徽标 = demo v5 内联样式（accent 底白字小圆角）
      ".qm-set-apibadge{display:inline-block;font-size:11px;font-weight:700;color:#fff;",
      "background:var(--app-accent, #ff7f16);border-radius:4px;padding:1px 6px;",
      "margin-left:8px;vertical-align:2px}",
      // 启用开关 = demo .switch 形态（34×19 胶囊 + 滑动白点），纯演示可点击
      ".qm-set-apiswitch{flex:0 0 auto;margin-left:auto;position:relative;width:34px;",
      "height:19px;border-radius:10px;border:none;padding:0;cursor:pointer;",
      "background:#d9d9d9;transition:background .2s}",
      ".qm-set-apiswitch.on{background:var(--app-accent, #ff7f16)}",
      ".qm-set-apiswitchdot{position:absolute;top:2px;left:2px;width:15px;height:15px;",
      "border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2);",
      "transition:left .2s}",
      ".qm-set-apiswitch.on .qm-set-apiswitchdot{left:17px}",
      ".qm-set-apinote{font-size:11px;color:var(--app-text-tertiary,#94a3b8)}",
      // 发送测试 = demo .btn-test 形态（透明底 + border-strong 边框小按钮）
      ".qm-set-apifoot{display:flex;gap:8px;justify-content:flex-end;margin-top:2px}",
      ".qm-set-apitest{min-width:0;height:28px;padding:0 12px;font-size:12px;",
      "border-radius:6px;background:transparent;cursor:pointer;",
      "border:1.5px solid var(--app-border-strong,#cbd5e1);",
      "color:var(--app-text-secondary,#4e5969);transition:all .15s}",
      ".qm-set-apitest:hover{border-color:var(--app-accent, #ff7f16);",
      "color:var(--app-accent, #ff7f16)}",
      // ── 自定义 API · 必传可见性与参数行（US-020，2026-11-23）──
      // boss 核心诉求原文：「用户不知道哪些是属于必传项，是否符合大部分的
      // API 请求以及参数要求」。以下样式全部服务于「必传一眼可见」。
      //
      // 必传星号：红色，与正文有足够对比度（不用 accent 色，避免和「新增」
      // 这类主动作混淆——**危险/必填用红、可选用灰**是本项目的既有口径）。
      ".qm-apireq{color:#d92d20;font-weight:700;margin-left:2px}",
      // 区块图例：一行小字说明「标 * 为必传项」，放在表单顶部
      ".qm-apilegend{font-size:11px;color:var(--app-text-tertiary,#94a3b8);",
      "margin:2px 0 6px}",
      // 顶部汇总条：缺项时橙色告警，齐备时绿色确认。
      // 两种态用同一元素切换 class，避免布局跳动。
      ".qm-apistatus{display:flex;align-items:center;gap:6px;font-size:12px;",
      "padding:6px 10px;border-radius:6px;margin:8px 0}",
      ".qm-apistatus.miss{background:rgba(212,107,8,.08);color:#d46b08;",
      "border:1px solid rgba(212,107,8,.35)}",
      ".qm-apistatus.ok{background:rgba(56,158,13,.08);color:#389e0d;",
      "border:1px solid rgba(56,158,13,.35)}",
      // 系统字段区：锁定不可删，用浅底区分于用户自定义区
      ".qm-apisysblock{background:var(--app-surface-subtle,rgba(127,127,127,.06));",
      "border:1px solid var(--app-border-subtle,rgba(127,127,127,.18));",
      "border-radius:6px;padding:8px 10px;margin:6px 0}",
      ".qm-apisysrow{display:flex;align-items:center;gap:8px;font-size:12px;",
      "padding:3px 0}",
      ".qm-apisysname{flex:0 0 78px;font-weight:600;",
      "color:var(--app-text-primary,#1e293b)}",
      ".qm-apisysval{flex:1 1 auto;color:var(--app-text-secondary,#4e5969);",
      "font-family:SF Mono,Monaco,Consolas,monospace;font-size:11px}",
      ".qm-apisystag{flex:0 0 auto;font-size:11px;padding:1px 5px;border-radius:3px;",
      "background:rgba(217,45,32,.1);color:#d92d20}",
      // 参数行表格：参数名 / 参数值 / 必填 / 操作 四列
      ".qm-apiparamhead,.qm-apiparamrow{display:flex;align-items:center;gap:6px;",
      "font-size:12px}",
      ".qm-apiparamhead{padding:0 0 4px;color:var(--app-text-tertiary,#94a3b8);",
      "font-size:11px}",
      ".qm-apiparamrow{padding:3px 0;position:relative}",
      ".qm-apiparamrow.miss{padding-left:7px}",
      // 必传未填的整行标红竖条：比只标红色文字更醒目
      ".qm-apiparamrow.miss::before{content:'';position:absolute;left:0;top:2px;",
      "bottom:2px;width:3px;border-radius:2px;background:#d92d20}",
      ".qm-apipk,.qm-apipv{min-width:0;height:26px;padding:0 7px;font-size:12px;",
      "border-radius:5px;border:1px solid var(--app-border-strong,#cbd5e1);",
      "background:var(--app-surface-raised,#fff);color:inherit;font-family:inherit}",
      ".qm-apipk{flex:0 0 34%}",
      ".qm-apipv{flex:1 1 auto}",
      ".qm-apipk.bad,.qm-apipv.bad{border-color:#d92d20}",
      ".qm-apireqbox{flex:0 0 auto;display:inline-flex;align-items:center;gap:3px;",
      "font-size:11px;color:var(--app-text-secondary,#4e5969);cursor:pointer}",
      ".qm-apidel{flex:0 0 auto;width:24px;height:24px;border:none;background:none;",
      "color:var(--app-text-tertiary,#94a3b8);cursor:pointer;font-size:13px;",
      "border-radius:4px}",
      ".qm-apidel:hover{color:#d92d20;background:rgba(217,45,32,.08)}",
      ".qm-apiadd{align-self:flex-start;height:26px;padding:0 10px;font-size:12px;",
      "border-radius:5px;border:1px dashed var(--app-border-strong,#cbd5e1);",
      "background:transparent;color:var(--app-accent, #ff7f16);cursor:pointer}",
      ".qm-apiadd:hover{border-color:var(--app-accent, #ff7f16);",
      "background:var(--app-accent-soft, rgba(255,127,22,.06))}",
      // 请求预览：等宽字体、浅底、可滚动，让用户直接对照对方 API 文档
      ".qm-apipreview{margin:6px 0 0;padding:8px 10px;border-radius:6px;",
      "background:var(--app-surface-subtle,rgba(127,127,127,.06));",
      "border:1px solid var(--app-border-subtle,rgba(127,127,127,.18));",
      "font-family:SF Mono,Monaco,Consolas,monospace;font-size:11px;",
      "line-height:1.55;white-space:pre-wrap;word-break:break-all;",
      "max-height:180px;overflow:auto;color:var(--app-text-secondary,#4e5969)}",
      ".qm-apipreviewlabel{font-size:11px;color:var(--app-text-tertiary,#94a3b8);",
      "margin-top:8px}",
      // 高级模式开关行
      ".qm-apiadvrow{display:flex;align-items:center;gap:8px;margin:8px 0 4px;",
      "font-size:12px}",
      ".qm-apibody{width:100%;min-height:96px;padding:8px 10px;font-size:12px;",
      "border-radius:6px;border:1px solid var(--app-border-strong,#cbd5e1);",
      "background:var(--app-surface-raised,#fff);color:inherit;",
      "font-family:SF Mono,Monaco,Consolas,monospace;resize:vertical}",
      ".qm-apibody.bad{border-color:#d92d20}",
      // 测试结果行
      ".qm-apitestres{font-size:11px;line-height:1.6;word-break:break-all}",
      ".qm-apitestres.ok{color:#389e0d}",
      ".qm-apitestres.err{color:#d92d20}",
    ].join("");
    document.head.appendChild(el);
  } catch (_) { /* ignore */ }
}

function apiUrl(path: string): string {
  try {
    const h = host();
    if (typeof h.getApiUrl === "function") return h.getApiUrl(path);
  } catch (_) { /* ignore */ }
  return "/api" + path;
}

// The host injects only {React, ReactDOM, antd, antdIcons, apiBaseUrl,
// getApiUrl, getApiToken, prepareBrowserSession, usesBrowserSession} into
// window.QwenPaw.host — verified in the shipped bundle.  There is NO
// getSelectedAgentId and NO getCurrentSessionId, so both used to resolve to
// "" and every request went out unaddressed.  Anything we learn about the
// live chat is therefore cached here and reused (see cacheHostContext).
let _hostAgentId = "";
let _hostSessionId = "";

/** Remember what the backend told us about the live chat.
 *  /question-modal/resolve returns both `session_id` and `agent_id`, which is
 *  the only reliable source available to an injected card. */
function cacheHostContext(sessionId?: string, agentId?: string): void {
  if (sessionId) _hostSessionId = sessionId;
  if (agentId) _hostAgentId = agentId;
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const h = host();
    const token = typeof h.getApiToken === "function" ? h.getApiToken() : "";
    if (token) headers["Authorization"] = "Bearer " + token;
    let agentId =
      typeof h.getSelectedAgentId === "function" ? h.getSelectedAgentId() : "";
    if (!agentId) agentId = _hostAgentId;         // learned from /resolve
    if (agentId) headers["X-Agent-Id"] = agentId;
  } catch (_) { /* ignore */ }
  return headers;
}

function currentSessionId(): string {
  try {
    const h = host();
    if (typeof h.getCurrentSessionId === "function") {
      const v = h.getCurrentSessionId() || "";
      if (v) return v;
    }
  } catch (_) { /* ignore */ }
  const w = (window as any).currentSessionId;
  if (typeof w === "string" && w) return w;
  // BUG-2026-1114-01 兜底：frpc/公网域名等特殊接入下，宿主 SDK 可能取不到
  // 会话（页面 origin 与常规入口不同，sessionStorage 也不可靠）。最后从
  // pathname 的 /chat/<uuid> 抽取会话 UUID。必须校验标准 UUID 形态
  // （8-4-4-4-12 十六进制），避免把 /chat/<session_id>（时间戳-随机串形态）
  // 误当成 chat UUID。
  try {
    const m = /\/chat\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:[/?#]|$)/
      .exec((typeof window !== "undefined" && window.location && window.location.pathname) || "");
    if (m && m[1]) return m[1].toLowerCase();
  } catch (_) { /* ignore */ }
  return _hostSessionId;                          // learned from /resolve
}
// 仅供无头回归（harness_rescue.mjs [T2]）探测寻址结果；生产路径零消费。
(globalThis as any).__qmSessionProbe = currentSessionId;

// ── 前端页面心跳（2026-11-19 双场景通知）────────────────────────────
// 后端按「最近触达 ≤120s」判定 PC 端打开 vs 后台运行，从而在发提醒时
// 选择 notify_channel_pc / notify_channel_bg。问卷面板的 pending 轮询是
// 副信号，但 SSE 长连接期间没有周期性 HTTP 请求 → 在线用户会被误判成
// 「后台」。这里用独立于问卷面板的全局定时器：页面活着每 30s 打一次，
// 与问卷面板是否挂载无关。
let _qmHbTimer: any = null;
function qmStartHeartbeat(): void {
  if (_qmHbTimer) return;
  // 定时器来源要兜底：无头回归 harness 的 fake window 不一定有 setInterval
  // （实测 TypeError: window.setInterval is not a function，模块加载即崩）。
  // 优先 window，退 globalThis；两者都没有（纯测试桩）就不启动心跳。
  const S: any = (typeof window !== "undefined" && typeof (window as any).setInterval === "function")
    ? window
    : (typeof globalThis !== "undefined" && typeof (globalThis as any).setInterval === "function"
      ? globalThis : null);
  if (!S) return;
  _qmHbTimer = S.setInterval(() => {
    try {
      void fetch(apiUrl("/heartbeat"), {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ session_id: currentSessionId() || "" }),
      }).catch(() => { /* 心跳失败静默：不影响页面 */ });
    } catch (_) { /* 静默 */ }
  }, 30000);
}
qmStartHeartbeat();

/** Agent id for this card's requests.
 *
 *  `_hostAgentId` is only learned after a `/resolve` round-trip, so on the very
 *  first mount it is still empty — passing it verbatim sent `agent_id=` (blank)
 *  and made the server's session_id→chat_uuid lookup ambiguous whenever two
 *  agents share a session_id.  Ask the host first; fall back to the learned id.
 */
function currentAgentId(): string {
  try {
    const h = host();
    const v = typeof h.getSelectedAgentId === "function" ? (h.getSelectedAgentId() || "") : "";
    if (v) return v;
  } catch (_) { /* ignore */ }
  return _hostAgentId;
}

// ── Manual-mode reminder (Web Notification) ────────────────────────────
//
// The browser cannot call Win32 APIs; `Notification` is the only channel that
// surfaces outside the tab (Windows shows it in the action centre).  Three
// constraints shape the implementation:
//   1. permission is per-origin and can be denied → fall back to an in-page
//      highlight instead of failing silently;
//   2. it only fires while the page is alive — nothing can be delivered once
//      the tab is closed;
//   3. it must fire ONCE per survey: a reminder that repeats on every question
//      becomes the thing you want to silence.

/** Cards already notified, so a remount does not re-notify. */
const _notifiedCards: Record<string, boolean> = {};

/** Show the reminder for one card.  Returns how it was delivered. */
async function notifyManualSurvey(
  callId: string, title: string, count: number,
): Promise<"system" | "inpage" | "skipped"> {
  if (typeof window === "undefined") return "skipped";
  if (_notifiedCards[callId]) return "skipped";

  // Cross-reload guard: a page refresh remounts the card with the same callId,
  // and re-notifying after a refresh is exactly the "nagging" behaviour to avoid.
  try {
    const key = "qm:v1:notified:" + callId;
    if (window.localStorage && window.localStorage.getItem(key) === "1") {
      _notifiedCards[callId] = true;
      return "skipped";
    }
    window.localStorage.setItem(key, "1");
  } catch (_) { /* private mode: fall through, in-memory guard still applies */ }
  _notifiedCards[callId] = true;

  const body = count > 0
    ? ("「" + title + "」有 " + count + " 道题等你作答")
    : ("「" + title + "」等你作答");

  // ── 频道通知已上移到后端（#91 接线，2026-11-14）─────────────────────
  //
  // 问卷创建瞬间由 plugin.py 的 tool 调用 notify_survey_pending 完成
  // （关掉浏览器也能送达）。本 effect 只在页面存活时执行，若在这里再发
  // 一遍，同一份问卷会被前端 + 后端各推一次 —— 因此前端**只负责浏览器
  // Notification**，不再走任何频道通道。

  const N = (window as any).Notification;
  if (!N) return "inpage";

  try {
    // Ask only when we actually need it (裁定 q2): prompting on first use keeps
    // the permission dialog attached to a user-visible action.
    if (N.permission === "default") {
      const got = await new Promise<string>((resolve) => {
        let settled = false;
        const done = (v: string) => { if (!settled) { settled = true; resolve(v); } };
        try {
          const p = N.requestPermission((v: string) => done(v));
          if (p && typeof p.then === "function") p.then(done).catch(() => done("denied"));
        } catch (_) { done("denied"); }
        // A browser that never settles must not hang the card.
        setTimeout(() => done(N.permission || "denied"), 8000);
      });
      if (got !== "granted") return "inpage";
    }
    if (N.permission !== "granted") return "inpage";

    const n = new N("问卷等待作答", { body, tag: "qm-" + callId, renotify: false });
    // Clicking the notification should bring the tab back, otherwise the user
    // still has to hunt for it.
    n.onclick = () => {
      try { (window as any).focus(); } catch (_) { /* ignore */ }
      try { n.close(); } catch (_) { /* ignore */ }
    };
    return "system";
  } catch (_) {
    return "inpage";
  }
}

/** The session this card belongs to, with fallbacks that do not depend on a
 *  host API that does not exist.  Preference order: the id the backend bound
 *  to this very tool call → whatever /resolve reported globally → the host. */
function cardSessionId(callId: string): string {
  const stored = recallReqId(callId);
  if (stored && stored.session_id) return stored.session_id;
  return currentSessionId();
}

// ══════════════════════════════════════════════════════════════════
// 「agent 已恢复输出」后台判定（2026-10-22 四次裁定：改后台计时）
// ══════════════════════════════════════════════════════════════════
//
// 为什么重做（前三轮都失败的记录，别再走回头路）：
//   · 判据 1「兄弟项 + data-role + 非空文本」在两种宿主布局下**一个假阳一个假阴**：
//     提交瞬间宿主会插入「生成中」占位气泡（实测 `textContent === "-"`，长度 1 却
//     非空）→ 立刻停表冻结「等待 0s」；反过来，当正文与卡片被合并进**同一个**消息
//     项时，「只向后看」永远找不到 → 永不停表。
//   · 判据 2 为了抓住事件把 MutationObserver 挂在**整个 body** 上。流式输出每秒
//     产生大量 mutation，每次都触发一次全量 DOM 扫描，**抢主线程** → 文字明明已经
//     到达却画不出来，用户视角就是「提交问卷后模型等了几秒才输出」。
//   · 前台每秒读秒本身又带来「重挂载把命令式文本冲回 0」这一类问题。
//
// 用户裁定（本次）：前台**去掉读秒**，改**后台计时**——不需要精准，只要判到前台
// 已有模型输出就停掉自己的定时器；越过阻塞阈值才追加「释放阻塞」指引；计时本身
// 绝不允许再干扰模型输出。
//
// 由此确立的三条硬约束：
//  1. **零观察者**：不挂 MutationObserver。改为低频轮询（BG_POLL_MS），且优先排在
//     浏览器空闲时段（requestIdleCallback）跑，主线程忙时自动让路。
//  2. **判据与 DOM 结构无关**：只看「本张卡片之外的文本净增长」，不再假设卡片是
//     兄弟项还是同项；计数前剔掉宿主占位符 `-`、流式光标 `▋` 等噪音，避免假阳。
//  3. **宁可迟停，不可谎报**：判不出来就不动（最多到寿命上限整行退休）。因为前台
//     **不再显示任何秒数**，结构上不可能再出现「等待 0s」这类谎报。
//
// 成本对照（这次是真正归零的那部分）：等待期内 React 渲染次数 = 至多 2 次
// （越过软阈值追加一次提示、到上限退休一次），旧版是每秒重建整棵卡片 ≈10 节点/秒。

// 等待行的寿命上限（秒）。模块级常量 = 唯一口径：渲染、计时链、退休判定与文案
// 函数都用它，禁止在任一处再写死数字。
/** 等待提示阈值的内建默认（秒）。实时值来自生效配置的 wait_hint_sec；
 *  这个常量只在配置尚未解析时兜底，避免出现「读不到就 0 秒」的退化。 */
const WAIT_HINT_DEFAULT_SEC = 180;


// 阻塞阈值（秒）：越过它才在等待行追加「多为限流/报错 + 点右上角  释放阻塞」的指引。
// 2026-10-22 用户裁定把 180 收紧到 20——真限流时等 3 分钟才提示等于没提示。
const WAIT_SOFT_SEC = 20;
// 后台轮询间隔（毫秒）。180s 窗口内最多 ~30 次判定，每次只读两个 textContent 长度。
const BG_POLL_MS = 6000;
// 单题用时提示阈值（毫秒）。用户 2026-10-22 裁定：每题独立 60s，切题/回题清零，
// 超时**只提示**（不强制跳题），且计时停在该值——因此无需每秒读秒，一个定时器足够。
/** Schema default for「题级计时提示」(seconds).  0 = 提示关闭.
 *  The live value comes from the effective config; this is only the fallback
 *  so the constant can never drift from SETTINGS_SCHEMA silently. */
const SLOW_Q_SEC_DEFAULT = 60;
const SLOW_Q_MS = SLOW_Q_SEC_DEFAULT * 1000;
// 「卡外文本净增长」多少字符才算模型真的产出了内容。取 8：短于一句话的开头，
// 又长到不会被「展开/收起」之类的按钮文案抖动误触发。
const RESUME_MIN_GROWTH = 8;

function _dom(): any {
  try {
    return typeof document !== "undefined" && document
      && typeof document.querySelectorAll === "function" ? document : null;
  } catch (_) { return null; }
}

// 宿主占位符与流式光标：这些出现时模型其实**还没有**产出可读内容，
// 计长度前一律剔除（16:33 现场取到的真实样本就是 `data-role="assistant"` + "-"）。
const _NOISE_RE = /[\s\-\u2013\u2014\u2015_\u00b7\u2022\u2026\u22ef\u2588-\u2593\u258b-\u258d\u25a0-\u25a3|\u23b8]+/g;

function _meaningfulLen(s: any): number {
  try { return String(s || "").replace(_NOISE_RE, "").length; } catch (_) { return 0; }
}

/** 本卡**之外**的页面文本长度；返回 -1 = 定位不到本卡（未知 ≠ 已恢复）。
 *  用「整页 − 本卡」而不是「本卡之后的兄弟项」，就是为了对宿主怎么排 DOM
 *  不再做任何假设——那套假设已经被两次线上现象证伪了。 */
function externalTextLen(callId: string): number {
  const d = _dom();
  if (!d) return -1;
  let cardEl: any = null;
  try { cardEl = d.querySelector('[data-qm-card-id="' + callId + '"]'); }
  catch (_) { return -1; }
  if (!cardEl) return -1;
  let page = -1;
  try {
    page = _meaningfulLen((d.body || d.documentElement || {}).textContent);
  } catch (_) { return -1; }
  return page - _meaningfulLen(cardEl.textContent);
}

/** 等待行的**唯一文案真相源**（纯函数，无 hooks）。
 *  用户裁定 q0=「静」：等待期**全程一句固定文案、不显示秒数**，只有越过阻塞
 *  阈值才追加释放指引。后台判定到「模型已继续输出」时**只停自己的定时器、
 *  不改文案**（该行随即按寿命上限退休），因此不可能出现任何假阳/假阴的数字。
 *  phase: "waiting" 正常等待 | "stalled" 越过阻塞阈值 */
function waitPhaseText(phase: string): string {
  if (phase === "stalled") {
    return "已提交，模型处理中 · 已越过阻塞阈值，多为模型限流/报错；"
      + "若发新消息报「A task is already running」，点右上角释放阻塞图标";
  }
  return "已提交，模型处理中";
}

/** 卡片当前该不该显示等待行。返回 null = 不显示（失效卡 / 跳过卡 / 未提交 /
 *  用户已手动释放 / 后台计时已在寿命上限处退休 / 历史卡）。
 *  `observed` = 本实例真的在等这段（刚提交，或挂载仍在寿命窗口内的近期卡）。
 *  这一条必须有：前台不再读秒后，`elapsed` 已经不参与渲染，若不加闸门，一张
 *  十分钟前的历史卡会因为「submittedAt 存在且未退休」而显示「模型处理中」——
 *  那就是谎报（用户裁定 q1=分情况：历史卡不显示）。
 *  `retired` = 整行退休；它与「后台判定成功」无关——判定成功只停轮询、不改视图。 */
function waitLineFor(st: {
  submittedAt: number; deadReason: string; releasedNote: string;
  skippedAll: boolean; retired: boolean; pastSoft: boolean; observed: boolean;
}): { phase: string } | null {
  if (!st.submittedAt || st.deadReason || st.skippedAll) return null;
  if (!st.observed) return null;
  // 用户手动释放过 → 让位给释放说明（releasedNote 本身渲染在同一个槽位）。
  if (st.releasedNote) return null;
  if (st.retired) return null;
  return { phase: st.pastSoft ? "stalled" : "waiting" };
}

/** 把一次判定排在浏览器空闲时段跑，避免与流式渲染抢主线程（用户要求「计时不许
 *  影响模型继续输出」的落点）。**节奏由外层 setTimeout(BG_POLL_MS) 保证**，这里
 *  只决定"这一次在什么时候执行"，所以没有 requestIdleCallback 时立即执行即可
 *  ——若在这里再补一个 BG_POLL_MS，轮询周期会莫名翻倍（harness 无 rIC 即中招）。 */
function whenIdle(fn: () => void): void {
  try {
    const w: any = typeof window !== "undefined" ? window : null;
    if (w && typeof w.requestIdleCallback === "function") {
      w.requestIdleCallback(fn, { timeout: BG_POLL_MS });
      return;
    }
  } catch (_) { /* fall through */ }
  try { setTimeout(fn, 0); } catch (_) { /* ignore */ }
}

// ══════════════════════════════════════════════════════════════════
// AI analysis — model capsules, preferences, markdown
// ══════════════════════════════════════════════════════════════════

/** Analysis preferences.
 *
 *  These are **global**, not per card.  Keying them by tool-call id (the old
 *  behaviour) made every new survey start from the defaults, so the capsule's
 *  model selection appeared to "reset" on each question_modal call — a new
 *  call always means a new tool_call_id.
 *
 *  Disk (`analysis_prefs.json`, via GET/POST /question-modal/prefs) is the
 *  single source of truth so the choice is identical across browsers, agents
 *  and plugin restarts.  localStorage is only an instant mirror: it lets a
 *  card paint the right capsule before the GET lands, and keeps things working
 *  if the backend is unreachable.
 */
const AN_PREF_KEY = "qm:v1:analysis:global";
const AN_PREF_PREFIX = "qm:v1:analysis:";

/** How a survey card is driven.
 *
 *  - ``ai``        — analyse the question on screen with a model call, then
 *                    auto-fill → advance → auto-submit (the original #4 flow).
 *  - ``recommend`` — consume the recommendation that the MODEL already attached
 *                    when it authored the question (``recommended``), falling
 *                    back to a previously cached analysis.  **Never fires a
 *                    model call**, and drives the same fill → advance → submit
 *                    loop.  Questions with no recommendation are skipped.
 *  - ``manual``    — the user answers by hand.
 */
type AnMode = "ai" | "recommend" | "manual";

interface AnalysisPrefs {
  mode: AnMode;                 // three-way driving mode (see AnMode)
  modelId: string;              // "<provider>:<model>" capsule selection
  withContext: boolean;         // use previous decision + session history
  parallel: boolean;            // per-question calls in parallel vs. serial
}

const AN_PREF_DEFAULTS: AnalysisPrefs = {
  mode: "manual",
  modelId: "",
  withContext: false,
  parallel: false,
};

/** Coerce an arbitrary value into a driving mode.  Single place that decides
 *  what a legal mode is — the schema validator on the server agrees with it. */
function normMode(v: any): AnMode {
  return v === "ai" || v === "recommend" ? v : "manual";
}

function normPrefs(v: any): AnalysisPrefs {
  if (!v || typeof v !== "object") return { ...AN_PREF_DEFAULTS };
  // Backend spells the fields `model_id` / `with_context`; the localStorage
  // mirror keeps camelCase.  Accept both so either side can seed a card.
  const mid = v.modelId !== undefined ? v.modelId : v.model_id;
  const wc = v.withContext !== undefined ? v.withContext : v.with_context;
  return {
    // Three-way mode.  Anything unrecognised (including legacy payloads that
    // only ever wrote "ai"/"manual") degrades to "manual" — the safe default
    // that never drives the form on its own.
    mode: v.mode === "ai" || v.mode === "recommend" ? v.mode : "manual",
    modelId: typeof mid === "string" ? mid : "",
    withContext: !!wc,
    parallel: !!v.parallel,
  };
}

/** Instant read of the localStorage mirror (never blocks the first paint). */
function loadAnalysisPrefs(): AnalysisPrefs {
  try {
    const raw = localStorage.getItem(AN_PREF_KEY);
    if (!raw) return { ...AN_PREF_DEFAULTS };
    return normPrefs(JSON.parse(raw));
  } catch (_) { return { ...AN_PREF_DEFAULTS }; }
}

function saveAnalysisPrefs(prefs: AnalysisPrefs): void {
  try {
    localStorage.setItem(AN_PREF_KEY, JSON.stringify(prefs));
  } catch (_) { /* best effort — quota / private mode */ }
}

/** Drop the legacy per-card prefs (`qm:v1:analysis:<tool_call_id>`).
 *
 *  Those were the source of the「模型胶囊每次被重置」report: a new tool_call_id
 *  never matched the old key.  Nothing reads them any more and nothing else
 *  sweeps them, so without this they would accumulate one entry per survey
 *  forever.
 */
function sweepLegacyPrefs(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf(AN_PREF_PREFIX) === 0 && k !== AN_PREF_KEY) doomed.push(k);
    }
    doomed.forEach((k) => localStorage.removeItem(k));
  } catch (_) { /* best effort */ }
}

/** Pull the authoritative prefs from disk; null when unreachable. */
async function fetchRemotePrefs(): Promise<AnalysisPrefs | null> {
  try {
    const resp = await fetch(apiUrl("/question-modal/prefs"), { headers: authHeaders() });
    if (!resp.ok) return null;
    const d = await resp.json();
    if (!d || !d.ok || !d.prefs) return null;
    return normPrefs(d.prefs);
  } catch (_) { return null; }
}

/** Push one patch to disk (fire-and-forget; the mirror is already updated). */
function pushRemotePrefs(patch: Partial<AnalysisPrefs>): void {
  const body = {
    mode: patch.mode,
    model_id: patch.modelId,
    with_context: patch.withContext,
    parallel: patch.parallel,
  };
  try {
    fetch(apiUrl("/question-modal/prefs"), {
      method: "POST", headers: authHeaders(), body: JSON.stringify(body),
    }).catch(() => { /* keep the localStorage mirror; retry on next change */ });
  } catch (_) { /* ignore */ }
}

/** Load the global prompt-template library (REQ-001/005).  Returns [] when the
 *  backend is unreachable — the card then simply keeps its built-in behaviour. */
async function fetchTemplates(): Promise<{ items: any[]; defaultId: string }> {
  try {
    const resp = await fetch(apiUrl("/question-modal/templates"), { headers: authHeaders() });
    if (!resp.ok) return { items: [], defaultId: "" };
    const d = await resp.json();
    const items = (d && Array.isArray(d.items)) ? d.items : [];
    return { items, defaultId: (d && d.default_id) || "" };
  } catch (_) { return { items: [], defaultId: "" }; }
}

/** Persist a session-level override for one key.
 *
 *  Fire-and-forget on purpose: the card switches its own mode immediately (the
 *  user asked for that click to take effect NOW, not after a round-trip), and
 *  the write only decides what the NEXT survey in this chat starts from.  A
 *  failed write is logged, not surfaced — it cannot corrupt the current card.
 */
// ── 阶段 1（2026-11-07 用户裁定）：后端是唯一真值，前端只渲染 + 发 action ──
//
// 为什么要换掉阶段 0 的做法：阶段 0 只是「上报 + 影子比对」，前端仍然是权威，
// 于是一份问卷在两个标签页里就有两份真相，靠 localStorage storage 事件互抄
// （用户看到的「在推荐和自动之间不停切换」）。用户裁定：state 权威整体后移。
//
// 现在三条通道各司其职：
//   ① GET  /survey-state    首帧快照（SSE 连上之前的窗口期靠它）
//   ② GET  /survey-stream   SSE 增量（连上后所有变化都由它推）
//   ③ POST /survey-action   前端动作 → 后端裁决 → 广播回所有标签页
//
// `origin` 字段是这套机制的关键：本页的操作会立刻收到自己的回声，如果无脑
// 用它覆盖本地 state，用户正在输入的文本会被旧值冲掉、光标跳到行首。所以
// 回声只同步 rev，别人的修改才覆盖本地。

/** 把用户动作发给后端裁决。返回后端的裁决结果（不抛错）。 */
async function postSurveyActionAsync(
  callId: string, action: string, payload: Record<string, any>,
): Promise<{ accepted: boolean; reason: string; state: any } | null> {
  if (!callId) return null;
  try {
    const resp = await fetch(apiUrl("/question-modal/survey-action"), {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        tool_call_id: callId, action, payload, origin: tabId(),
      }),
    });
    const d = await resp.json().catch(() => ({}));
    if (!resp.ok) return null;
    return {
      accepted: d.accepted !== false,
      reason: String(d.reason || ""),
      state: d.state || null,
    };
  } catch (_) {
    return null;        // 网络失败：调用方决定是否降级本地处理
  }
}

/** 读一次后端权威快照（SSE 连上之前的首帧）。 */
async function fetchSurveyState(
  callId: string,
): Promise<{ found: boolean; rev: number; state: any } | null> {
  if (!callId) return null;
  try {
    const resp = await fetch(
      apiUrl("/question-modal/survey-state?tool_call_id=" + encodeURIComponent(callId)),
      { headers: authHeaders() },
    );
    if (!resp.ok) return null;
    const d = await resp.json().catch(() => ({}));
    if (!d || d.ok === false) return null;
    return {
      found: !!d.found,
      rev: parseInt(d.rev || 0, 10) || 0,
      state: d.state || null,
    };
  } catch (_) {
    return null;
  }
}

/**
 * 订阅后端 state 流。
 *
 * 为什么用 SSE 而不是轮询：多个标签页轮询会把请求量按标签数放大，而轮询
 * 间隔内的跳步对「自动推进」是肉眼可见的卡顿。SSE 让后端一写就推，每个
 * 标签页各自订阅、各自渲染同一份 state —— 这正是宿主 run 的做法。
 *
 * 断线自动重连（指数退避，上限 10s），并在重连时带上 `since_rev` 让后端
 * 只补发缺的事件；`unreachable` 回调用于让调用方降级到本地驱动。
 */
function openSurveyStream(
  callId: string,
  handlers: {
    onSnapshot: (rev: number, state: any) => void;
    onChange: (ev: any) => void;
    onStatus: (connected: boolean) => void;
  },
): () => void {
  if (!callId) return () => { /* nothing to close */ };
  let closed = false;
  let es: any = null;
  let retry = 0;
  let timer: any = null;
  let sinceRev = 0;
  // 已彻底放弃重连（后端不支持 SSE，例如旧版本只返回 404）。
  let gaveUp = false;
  // 连续网络失败计数（2026-11-13）：用于分档退避，见 NET_* 常量。
  // 成一次流即清零，所以正常运行不受影响。
  let netFails = 0;
  let firstNetFailAt = 0;
  // 上一次上报给调用方的连接状态。**必须去重**：重连循环里每次失败都调
  // onStatus(false)，若不去重，空闲期每几秒就 setState 一次 → 整卡反复重建
  // （实测：静置 60s 触发 336 次 createElement）。这是纯粹的浪费，
  // 而且会让「计时已停在阈值、不再渲染」这类性能契约失效。
  let lastStatus: boolean | null = null;
  const emitStatus = (connected: boolean) => {
    if (closed || lastStatus === connected) return;
    lastStatus = connected;
    handlers.onStatus(connected);
  };

  const connect = () => {
    if (closed) return;
    try {
      // EventSource 不能自定义 header（鉴权走 fetch 的 Bearer），所以这里
      // 用 fetch + ReadableStream 手动解析 SSE，与宿主前端一致。
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const url = apiUrl("/question-modal/survey-stream")
        + "?tool_call_id=" + encodeURIComponent(callId)
        + "&since_rev=" + sinceRev;
      const opts: any = { headers: authHeaders() };
      if (ctrl) opts.signal = ctrl.signal;
      const closer = () => { try { ctrl && ctrl.abort(); } catch (_) { /* ignore */ } };
      es = closer;

      fetch(url, opts).then(async (resp) => {
        // ★ 反代/WAF 拦截识别（2026-11-13）。
        //
        // 被拦截时反代常返回 **200 + HTML**（登录页 / WAF 页 / 跳转页）。
        // 旧逻辑只看 resp.ok，于是把它当成"流已建立"→ 读完立刻重连 →
        // 实测 1 秒一次，比 502 更凶（12s 打 12 次）。必须判内容类型。
        const blocked = looksIntercepted(resp);
        if (!resp.ok || !resp.body || blocked) {
          // 后端明确不支持（404/501）→ SSE 只是增强通道，直接放弃重连，
          // 让调用方长期留在「降级到本地驱动」的确定状态。反复重试一个
          // 永远不存在的端点毫无意义，还会持续制造渲染。
          if (resp.status === 404 || resp.status === 501 || resp.status === 405) {
            gaveUp = true;
            emitStatus(false);
            return;
          }
          if (blocked) netFails += 1;   // 计入连续失败，交由 scheduleRetry 分档
          throw new Error(blocked ? "blocked" : ("HTTP " + resp.status));
        }
        retry = 0;
        netFails = 0;                 // 真建立了流 → 失败计数清零
        emitStatus(true);
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        const pump = () => {
          reader.read().then(({ done, value }: any) => {
            if (done) { scheduleRetry(); return; }
            buf += dec.decode(value, { stream: true });
            let idx: number;
            while ((idx = buf.indexOf("\n\n")) >= 0) {
              const chunk = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              chunk.split("\n").forEach((line: string) => {
                if (!line.startsWith("data: ")) return;
                let ev: any = null;
                try { ev = JSON.parse(line.slice(6)); } catch (_) { return; }
                if (!ev) return;
                if (ev.kind === "snapshot") {
                  sinceRev = Math.max(sinceRev, parseInt(ev.rev || 0, 10) || 0);
                  handlers.onSnapshot(sinceRev, ev.state || null);
                } else if (ev.kind === "change") {
                  sinceRev = Math.max(sinceRev, parseInt(ev.rev || 0, 10) || 0);
                  handlers.onChange(ev);
                }
                // kind === "ping" → 心跳，什么也不做
              });
            }
            if (!closed) pump();
          }).catch(() => { scheduleRetry(); });
        };
        pump();
      }).catch(() => { scheduleRetry(); });
    } catch (_) {
      scheduleRetry();
    }
  };

  const scheduleRetry = () => {
    if (closed || gaveUp) { return; }
    emitStatus(false);
    // 计入连续失败（只在"没拿到流"时才会走到这里）
    netFails += 1;
    if (!firstNetFailAt) firstNetFailAt = Date.now();

    // 与 resolve 探测同一套分档（用户裁定方案C）：
    //   前几次 → 指数退避（最长 10s，原手感）
    //   达阈值 → 60s 低频探活
    //   超 15 分钟 → 彻底停（SSE 只是增强通道，停了就永久走本地驱动）
    if (netFails >= NET_FAIL_BEFORE_SLOW) {
      const failingFor = Date.now() - (firstNetFailAt || Date.now());
      if (failingFor >= NET_GIVEUP_AFTER_MS) {
        // 明确放弃：调用方会收到 onStatus(false) 并长期降级到本地驱动，
        // 不再产生任何 SSE 请求。这是设计允许的确定状态。
        gaveUp = true;
        emitStatus(false);
        return;
      }
      timer = setTimeout(connect, NET_SLOW_PROBE_MS);
      return;
    }
    retry = Math.min(retry + 1, 6);
    const delay = Math.min(10000, 500 * Math.pow(2, retry));
    timer = setTimeout(connect, delay);
  };

  connect();
  return () => {
    closed = true;
    if (timer) { try { clearTimeout(timer); } catch (_) { /* ignore */ } }
    if (es) { try { es(); } catch (_) { /* ignore */ } }
    lastStatus = null;
    handlers.onStatus(false);
  };
}

async function pushSessionOverride(
  patch: Record<string, any>, sessionId: string, agentId: string,
): Promise<boolean> {
  try {
    const resp = await fetch(apiUrl("/question-modal/session-prefs"), {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        chat_id: "",              // server resolves session_id → chat UUID
        session_id: sessionId,
        agent_id: agentId,
        settings: patch,
        // 2026-11-13 方案 D1：卡片上的即时操作（切模型/上下文/并行/模式）
        // 语义就是"在本会话里应用这项设置"，必须显式声明会话模式。
        //
        // 不声明会踩坑：本会话若处于 default，写进去的值不会生效；
        // 旧代码只是"碰巧对"（靠后端「有记录无标记→视为 session」的兼容
        // 分支），一旦那条分支按严格判定收敛，这里就会变成"改了没反应"。
        set_scope: "session",
      }),
    });
    return resp.ok;
  } catch (_) {
    return false;
  }
}

// ── Effective settings (single read path) ──────────────────────────────
//
// The server owns the three-layer merge (defaults → global → session); the
// client must NOT re-implement it.  Two places read settings (a card, and the
// settings panel), so they share this one function.
//
// Caching rule: the cache is MEMORY-ONLY and short-lived, and every card mount
// re-fetches.  That is deliberate — the agreed behaviour is "a saved change
// applies to new surveys; the card already on screen keeps its values", so a
// long-lived client cache would be the only thing able to serve stale data.
type EffectiveConfig = {
  config: Record<string, any>;
  globalKeys: string[];
  version: number;
  schema: any[];
  /** 后端给的判定：本 chat 是否已存在会话覆盖条目（唯一权威，不前端推导）。
   *  对应「会话模式 vs 默认模式」徽章与自动切页签。 */
  has_session: boolean;
  /** 本会话各键的最后写入时间（后端 `__keyts__`）。
   *  2026-11-13（需求 2）：打开面板时记下，保存时作为 `seen` 发回，
   *  后端据此判断「这个键在我看过之后是否被别处改过」。 */
  keyTs: Record<string, number>;
  /** 会话层的**原始**覆盖值（只含本会话显式改过的键）。
   *  2026-11-13：页签数据分层读取，不再共用"当前生效值" —— 否则切到默认
   *  模式后会话页签会显示成全局数据，点保存才突然跳回会话值。 */
  sessionConfig?: Record<string, any>;
  /** 全局层的**原始**值（磁盘 analysis_prefs）。 */
  globalConfig?: Record<string, any>;
  /** 基础配置原始值（不含时段覆盖）—— 2026-11-23 起与 globalConfig 同义，
   *  但语义更准确：会话层已移除，这一层就是「基础配置」本身。 */
  baseConfig?: Record<string, any>;
  /** 当前命中的时间策略（null = 未命中 → 用基础配置）。 */
  schedule?: { id: string; name: string } | null;
  /** 暂停状态 {schedule_id: {until(epoch秒), remain(秒)}}。
   *  2026-11-30：卡片据此在暂停到期后自动重拉配置、切回时间策略模式。 */
  pauses?: Record<string, { until: number; remain: number }>;
  /** 三个策略库的快照。 */
  libraries?: {
    param_sets?: any[];
    notify_profiles?: any[];
    schedules?: any[];
  };
};

let _cfgCache: { chatId: string; at: number; data: EffectiveConfig } | null = null;
const CFG_CACHE_MS = 1500;   // just enough to collapse same-tick double reads

async function fetchEffectiveConfig(
  chatId: string, force?: boolean, sessionId?: string, agentId?: string,
): Promise<EffectiveConfig | null> {
  const key = chatId || "";
  const extra = "&session_id=" + encodeURIComponent(sessionId || "")
    + "&agent_id=" + encodeURIComponent(agentId || "");
  if (!force && _cfgCache && _cfgCache.chatId === key
      && (Date.now() - _cfgCache.at) < CFG_CACHE_MS) {
    return _cfgCache.data;
  }
  try {
    const url = apiUrl(
      "/question-modal/effective-config?chat_id=" + encodeURIComponent(key) + extra,
    );
    const resp = await fetch(url, { headers: authHeaders() });
    if (!resp.ok) return null;
    const d = await resp.json();
    if (!d || d.ok !== true) return null;
    const data: EffectiveConfig = {
      config: (d.config || {}) as Record<string, any>,
      globalKeys: Array.isArray(d.global_keys) ? d.global_keys : [],
      version: typeof d.version === "number" ? d.version : 0,
      schema: Array.isArray(d.schema) ? d.schema : [],
      has_session: d.has_session === true,
      keyTs: (d.key_ts && typeof d.key_ts === "object") ? d.key_ts : {},
      // 分层原始数据（2026-11-13）：缺失时回落 {}，cfgValue 再用老路径兜底，
      // 保证旧后端（不返回这两字段）也不会白屏。
      sessionConfig: (d.session_config && typeof d.session_config === "object")
        ? d.session_config : undefined,
      globalConfig: (d.global_config && typeof d.global_config === "object")
        ? d.global_config : undefined,
      // ── 策略库与命中策略（US-024，2026-11-23）──────────────────────
      //
      // 必须在这里显式透传：这个函数**只挑已知字段**构造 data，
      // 后端返回的新字段若不登记就会被静默丢弃（本轮实测：库里明明有
      // 3 条策略，UI 上一张卡都渲染不出来，因为 libraries 在这一层就没了）。
      // 与 MEMORY「派生元数据不得在出口被裁掉」是同一类缺陷。
      baseConfig: (d.base_config && typeof d.base_config === "object")
        ? d.base_config : undefined,
      schedule: (d.schedule && typeof d.schedule === "object") ? d.schedule : null,
      // 暂停状态（2026-11-30）：显式透传，否则卡片拿不到到期时间、无法在
      // 暂停结束后自动切回时间策略模式（与 libraries 同类"出口裁掉"坑）。
      pauses: (d.pauses && typeof d.pauses === "object") ? d.pauses : undefined,
      libraries: (d.libraries && typeof d.libraries === "object")
        ? d.libraries : undefined,
    };
    _cfgCache = { chatId: key, at: Date.now(), data };
    return data;
  } catch (_) {
    return null;   // caller falls back to its built-in defaults
  }
}

/** Forget the cache.  Called after a save so the NEXT card cannot read the
 *  pre-save snapshot, and by tests. */
function invalidateConfigCache(): void {
  _cfgCache = null;
}


/** Chats that carry a session-level override (read-only for now). */
async function fetchSessionPrefs(): Promise<{ items: any[]; count: number; ok: boolean }> {
  try {
    const resp = await fetch(apiUrl("/question-modal/session-prefs"), { headers: authHeaders() });
    if (!resp.ok) return { items: [], count: 0, ok: false };
    const d = await resp.json();
    const items = (d && Array.isArray(d.sessions)) ? d.sessions : [];
    return { items, count: (d && d.count) || items.length, ok: true };
  } catch (_) { return { items: [], count: 0, ok: false }; }
}

// ══════════ 挂起问卷清理（2026-11-15）══════════
//
// 三件事分开：扫描（只读）/ 释放（收尾 state）/ 终止会话（兜底停 chat）。
// 后端返回的 `terminable` / `reason_code` 是唯一判据，前端只渲染与置灰，
// 不重算阈值或可终止性 —— 否则「面板说能终止、点下去没对象」会两边打架。

/** 扫描挂起问卷并分组。只读，不改变任何状态。
 *
 *  ★ 2026-11-15 起**不再传 older_than_sec**：阈值由后端读生效设置
 *    `release_after_sec`（单一真相源）。此前这里硬编码 1800，用户把阈值
 *    改成 1 小时后页面仍按 30 分钟分组 —— 「检查目标的影子」。
 */
async function fetchStaleSurveys(): Promise<any> {
  const resp = await fetch(apiUrl("/question-modal/stale-surveys"),
                           { headers: authHeaders() });
  if (!resp.ok) throw new Error("HTTP " + resp.status);
  return await resp.json();
}

/** 把后端返回写成模块状态。两组与拼接后的 rows 一起更新。 */
function applyStaleResult(d: any): void {
  const st = settingsState.stale;
  st.exceeded = (d && d.exceeded) || [];
  st.within = (d && d.within) || [];
  // 性质二分（2026-11-18）：判据唯一在后端（has_live_future），前端只消费。
  st.blocking = (d && d.blocking) || [];
  st.residual = (d && d.residual) || [];
  // rows 保持"两组拼接"，分页与既有渲染逻辑不用改
  st.rows = (d && d.items) || (st.blocking.concat(st.residual));
  st.threshold = (d && typeof d.threshold_sec === "number")
    ? d.threshold_sec : null;
  st.scanned = true;
}

/** 阈值文案：唯一入口，避免"30 分钟"这类字面量散落在多处后与设置漂移。 */
function staleThresholdText(sec: number | null): string {
  if (sec === null || sec === undefined) return "加载中…";
  if (sec <= 0) return "已关闭自动释放";
  if (sec % 3600 === 0) return `${sec / 3600} 小时`;
  return `${Math.round(sec / 60)} 分钟`;
}

/** 释放指定（或全部）挂起问卷。`all=true` 时后端只取当前扫描结果那一批。 */
async function postStaleRelease(body: any): Promise<any> {
  const resp = await fetch(apiUrl("/question-modal/stale-surveys/release"), {
    method: "POST", headers: authHeaders(), body: JSON.stringify(body),
  });
  const d = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((d && d.detail) || ("HTTP " + resp.status));
  return d;
}

/** 终止会话（兜底）。实测常见 stopped=false —— 会话往往早已不存在。 */
async function postStaleTerminate(ids: string[]): Promise<any> {
  const resp = await fetch(apiUrl("/question-modal/stale-surveys/terminate"), {
    method: "POST", headers: authHeaders(),
    body: JSON.stringify({ tool_call_ids: ids }),
  });
  const d = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((d && d.detail) || ("HTTP " + resp.status));
  return d;
}

/** 扫描并重绘。失败时把原因写进 msg（不静默、不假装空列表）。 */
async function staleScan(): Promise<void> {
  settingsState.stale.busy = true;
  // ★ 先给一条「进行中」文案再发请求（2026-11-15 用户反馈「点了没有任何结果，
  //   不知道是没数据还是异常」）。此前 busy 只改按钮文字，而按钮文字本身
  //   也因 props 漏传而看不见 → 用户得不到任何信号。现在三个时刻都有话：
  //   进行中 / 成功（含条数与耗时）/ 失败（含原因）。
  settingsState.stale.msgKind = "info";
  settingsState.stale.msg = "正在扫描…";
  settingsRenderPanel();
  const startedAt = Date.now();
  try {
    const d = await fetchStaleSurveys();
    applyStaleResult(d);
    // 重新扫描 = 新一批结果，页码回到第一页。不重置的话，上一批在第 3 页
    // 而新结果只有 1 页时，会渲染出「有数据但一片空白」（越界）。
    settingsState.stale.page = 0;
    settingsState.stale.resPage = 0;
    const n = settingsState.stale.rows.length;
    const nBl = settingsState.stale.blocking.length;
    const nRe = settingsState.stale.residual.length;
    const nEx = settingsState.stale.exceeded.length;
    const nWi = settingsState.stale.within.length;
    const cost = Date.now() - startedAt;
    settingsState.stale.msgKind = "ok";
    // 明确写出「扫了几条、两类各多少、阈值多少、耗时多少」——齐了才能区分
    // 「确实没有挂起项」与「接口返回了但内容为空」这类看起来一样的现象。
    const thr = staleThresholdText(settingsState.stale.threshold);
    settingsState.stale.msg = n > 0
      ? `扫描完成：共 ${n} 条挂起（正在阻塞 ${nBl} 条、异常残留 ${nRe} 条；`
        + `已超阈值 ${nEx} 条、观察期内 ${nWi} 条；阈值 ${thr}，耗时 ${cost}ms）`
      : `扫描完成：没有挂起的问卷（阈值 ${thr}，耗时 ${cost}ms）`;
  } catch (e: any) {
    // 扫描失败 ≠ 没有挂起项。必须区分：否则用户会把「请求失败」当成「很干净」。
    settingsState.stale.rows = [];
    settingsState.stale.exceeded = [];
    settingsState.stale.within = [];
    settingsState.stale.blocking = [];
    settingsState.stale.residual = [];
    settingsState.stale.scanned = false;
    settingsState.stale.msgKind = "error";
    settingsState.stale.msg = "扫描失败：" + (e && e.message ? e.message : String(e))
      + "（这不代表没有挂起项，请重试）";
  } finally {
    settingsState.stale.busy = false;
    settingsRenderPanel();
  }
}

/** 释放一批问卷，然后重扫。把「失败条数」如实报出来，绝不当成全部成功。
 *
 *  `verb` 控制文案动词（"释放"= 阻塞类唤醒；"清理"= 残留类收尾），
 *  两者走同一个后端端点（幂等），仅表述不同。
 */
async function staleRelease(ids: string[], verb: string = "释放"): Promise<void> {
  settingsState.stale.busy = true;
  settingsState.stale.msg = "";
  settingsRenderPanel();
  try {
    // ★ 不传 older_than_sec：目标已由调用方逐条指定，阈值不该参与。
    const d = await postStaleRelease({ tool_call_ids: ids });
    // 只用后端的分层计数：released=本次新收尾、already=本来就终态、failed=没成功。
    // 不能把 already 算进「已释放」，否则重复点一次会显示「又释放了 1 条」。
    const released = Number(d && d.released) || 0;
    const already = Number(d && d.already) || 0;
    const failed = Number(d && d.failed) || 0;
    settingsState.stale.msgKind = failed > 0 ? "warn" : "ok";
    settingsState.stale.msg = failed > 0
      ? `${verb} ${released} 条，${failed} 条未成功（见日志）`
        + (already ? `；${already} 条此前已处理` : "")
      : released > 0
        ? `已${verb} ${released} 条问卷` + (already ? `；${already} 条此前已处理` : "")
        : `无需${verb}：${already || ids.length} 条此前已处理`;
    const fresh = await fetchStaleSurveys();
    applyStaleResult(fresh);
  } catch (e: any) {
    settingsState.stale.msgKind = "error";
    settingsState.stale.msg = verb + "失败：" + (e && e.message ? e.message : String(e));
  } finally {
    settingsState.stale.busy = false;
    settingsRenderPanel();
  }
}

/** 批量释放：**只作用于已超阈值组**（boss 2026-11-15 裁定 D10）。
 *
 *  ★ 后端已强制该作用域（不读请求体阈值、关闭时直接 400），前端这里
 *    只做两件事：不发会误导的参数、按实情描述结果。
 *  ★ 观察期内的问卷不参与批量释放 —— 它们很可能正被另一个标签页作答，
 *    批量释放等于替用户交卷（历史裁定原文见后端的对应注释）。
 */
async function staleReleaseAll(): Promise<void> {
  settingsState.stale.busy = true;
  settingsState.stale.msg = "";
  settingsRenderPanel();
  try {
    const d = await postStaleRelease({ all: true });
    const released = Number(d && d.released) || 0;
    const failed = Number(d && d.failed) || 0;
    const already = Number(d && d.already) || 0;
    const req = Number(d && d.requested) || 0;
    settingsState.stale.msgKind = failed > 0 ? "warn" : "ok";
    settingsState.stale.msg = req === 0
      ? "当前没有可释放项"
      : failed > 0
        ? `释放 ${released}/${req} 条，${failed} 条未成功（见日志）`
        : `已释放 ${released} 条问卷` + (already ? `；${already} 条此前已释放` : "");
    const fresh = await fetchStaleSurveys();
    applyStaleResult(fresh);
  } catch (e: any) {
    settingsState.stale.msgKind = "error";
    settingsState.stale.msg = "批量释放失败：" + (e && e.message ? e.message : String(e));
  } finally {
    settingsState.stale.busy = false;
    settingsRenderPanel();
  }
}

/** 批量清理残留（2026-11-18 boss 裁定）：只作用于「异常残留」组。
 *
 *  残留 = 后端判定 has_live_future=false（孤儿/无句柄/已 done）——
 *  agent 早已不在等待。清理只是把未收尾的 state 收尾：无 Future 可唤醒、
 *  无副作用，因此不需要二次确认，也**不受阈值限制**（与 D10 的
 *  「观察期内不参与批量释放」不冲突：那条保护的是正在作答的人）。
 *  复用同一个 release 端点（幂等），仅文案按「清理」表述。
 */
async function staleCleanupAll(): Promise<void> {
  const ids = (settingsState.stale.residual || [])
    .map((r: any) => String(r && r.tool_call_id)).filter(Boolean);
  if (!ids.length) {
    settingsState.stale.msgKind = "info";
    settingsState.stale.msg = "当前没有可清理的残留问卷";
    settingsRenderPanel();
    return;
  }
  settingsState.stale.busy = true;
  settingsState.stale.msg = "";
  settingsRenderPanel();
  try {
    const d = await postStaleRelease({ tool_call_ids: ids });
    const released = Number(d && d.released) || 0;
    const already = Number(d && d.already) || 0;
    const failed = Number(d && d.failed) || 0;
    settingsState.stale.msgKind = failed > 0 ? "warn" : "ok";
    settingsState.stale.msg = failed > 0
      ? `清理 ${released} 条，${failed} 条未成功（见日志）`
      : `已清理 ${released} 条残留` + (already ? `；${already} 条此前已收尾` : "");
    const fresh = await fetchStaleSurveys();
    applyStaleResult(fresh);
    settingsState.stale.resPage = 0;
  } catch (e: any) {
    settingsState.stale.msgKind = "error";
    settingsState.stale.msg = "清理失败：" + (e && e.message ? e.message : String(e));
  } finally {
    settingsState.stale.busy = false;
    settingsRenderPanel();
  }
}

/** 终止会话（兜底）。stopped=false 时如实说明「会话已不存在」，不谎报成功。 */
async function staleTerminate(ids: string[]): Promise<void> {
  settingsState.stale.busy = true;
  settingsState.stale.msg = "";
  settingsRenderPanel();
  try {
    const d = await postStaleTerminate(ids);
    const res = (d && d.results) || [];
    const stopped = res.filter((r: any) => r && r.stopped).length;
    const gone = res.filter((r: any) => r && !r.stopped).length;
    settingsState.stale.msgKind = stopped > 0 ? "ok" : "warn";
    settingsState.stale.msg = stopped > 0
      ? `已终止 ${stopped} 个会话` + (gone ? `；${gone} 个会话已不存在` : "")
      : `${gone} 个会话已不存在或已空闲，无需终止（问卷数据仍可用「释放」清理）`;
  } catch (e: any) {
    settingsState.stale.msgKind = "error";
    settingsState.stale.msg = "终止会话失败：" + (e && e.message ? e.message : String(e));
  } finally {
    settingsState.stale.busy = false;
    settingsRenderPanel();
  }
}

/** Create/update a custom template.  Resolves to {ok,error?,items?} so the
 *  caller can surface the REQ-006 contract-validation message verbatim. */
async function saveTemplate(tpl: any): Promise<any> {
  try {
    const resp = await fetch(apiUrl("/question-modal/templates"), {
      method: "POST", headers: authHeaders(), body: JSON.stringify(tpl),
    });
    const d = await resp.json().catch(() => ({}));
    if (!resp.ok) return { ok: false, error: (d && d.error) || ("保存失败（" + resp.status + "）") };
    return { ok: true, items: (d && d.items) || [], saved: d && d.saved };
  } catch (e: any) {
    return { ok: false, error: "保存请求失败：" + (e && e.message ? e.message : e) };
  }
}

/** Delete a custom template (built-ins are rejected server-side, REQ-003). */
async function deleteTemplate(id: string): Promise<any> {
  try {
    const resp = await fetch(apiUrl("/question-modal/templates/" + encodeURIComponent(id)), {
      method: "DELETE", headers: authHeaders(),
    });
    const d = await resp.json().catch(() => ({}));
    if (!resp.ok) return { ok: false, error: (d && d.error) || ("删除失败（" + resp.status + "）") };
    return { ok: true, items: (d && d.items) || [] };
  } catch (e: any) {
    return { ok: false, error: "删除请求失败：" + (e && e.message ? e.message : e) };
  }
}

/** Model list for the capsule picker, from the host's own /models endpoint.
 *  Shape mirrors what prompt-forge consumes: ProviderInfo[] with
 *  models/extra_models, each ModelInfo carrying {id, name, is_free}. */
async function fetchProviders(): Promise<any[]> {
  try {
    const resp = await fetch(apiUrl("/models"), { headers: authHeaders() });
    if (!resp.ok) return [];
    const data = await resp.json();
    const list = Array.isArray(data) ? data : [];
    return list.filter((p: any) => {
      const models = [...(p.models || []), ...(p.extra_models || [])];
      const hasModels = models.length > 0;
      const active = !!p.api_key || p.require_api_key === false
        || p.is_local || p.is_custom;
      return hasModels && active;
    });
  } catch (_) { return []; }
}

/** Current active model, so a fresh card can pre-select something sensible. */
async function fetchActiveModel(): Promise<{ provider_id?: string; model?: string }> {
  try {
    const resp = await fetch(apiUrl("/models/active"), { headers: authHeaders() });
    if (!resp.ok) return {};
    const data = await resp.json();
    return data?.active_llm || {};
  } catch (_) { return {}; }
}

/** Render markdown to HTML.  `marked` is bundled (the host exposes no
 *  markdown component to plugins).  Output is escaped-then-formatted by
 *  marked's own defaults; we never feed it untrusted raw HTML. */
function renderMarkdown(md: string): string {
  if (!md) return "";
  try {
    return String(marked.parse(md, { async: false, breaks: true }));
  } catch (_) {
    // Never let a render error hide the analysis — fall back to a <pre>.
    return "<pre style='white-space:pre-wrap'>"
      + md.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      + "</pre>";
  }
}

function toast(kind: string, text: string): void {
  try {
    const m = antdLib().message;
    if (m && typeof m[kind] === "function") { m[kind](text); return; }
  } catch (_) { /* ignore */ }
  console.log("[question-modal]", kind, text);
}

// ── Types ──────────────────────────────────────────────────────────
// An option is either a plain string ("苹果") or an object with an explicit
// label/value pair — both shapes are accepted, no caller adaptation needed.
type OptDef = string | { label: string; value?: string };

interface QDef {
  /** Optional: the model often omits it (it is optional in the tool schema)
   *  while still sending `options`.  Always read it through `qType()`. */
  type?: "single" | "multi" | "text";
  title: string;
  options?: OptDef[];
  /** Hint used when `type` is omitted: true = pick several. */
  multiple?: boolean;
  /** Conditional visibility, e.g. { "q0": ["用 pm 设计器做表单"] }.
   *  Keys may be an index ("q0") or a question title; several keys = AND,
   *  several values on one key = OR.  Reference to a hidden/unknown
   *  question is treated as satisfied, so nothing hides by accident. */
  showIf?: Record<string, string | string[]>;
}
interface QA { type: string; value: string | string[]; other: string; skipped?: boolean;
  /** Why it was skipped.  `"no_recommend"` = the unattended driver skipped it
   *  because neither the question nor a cached analysis offered a choice.
   *  `"requires_human"` = the driver skipped an observation-only question
   *  (user decision 2026-11-07): only a real person can report what they saw,
   *  so the model must not fabricate an answer.
   *  `"optional"` = the question declares itself optional (user decision
   *  2026-11-17, REQ-2026-0072) and was left blank — nobody gave up anything,
   *  so it must NOT be reported as「用户主动跳过」.
   *  Absent = the user clicked「跳过本题」.  Kept apart so the回传 can tell
   *  「用户主动跳过」from「自动跳过」— they used to look identical. */
  skipped_by?: "no_recommend" | "requires_human" | "user" | "optional";
  /** Files the user attached under this question's「其他」box.  Each entry is
   *  what `/api/console/upload` returned: {url, file_name, size}. */
  attachments?: Attachment[]; }
/** One uploaded file, exactly as the host's upload endpoint reports it. */
interface Attachment { url: string; file_name: string; size?: number; }
interface PendingItem {
  request_id: string; session_id: string; title: string;
  questions: QDef[]; status: string;
}

const OTHER = "__other__";

// ══════════════════════════════════════════════════════════════════
// Condition evaluation for `showIf`
//
// Lenient by design: the agent writes questions in whatever natural shape
// it likes and this layer adapts.  Accepted key/value forms:
//   keys   : "q2" (index) | "打印页面要新建能力吗" (title)
//   values : "选项文字" | "=选项文字" (exact) | 任意数组 (= OR)
//   options: ["A","B"] | [{label, value}]
// ══════════════════════════════════════════════════════════════════

/** The value recorded for an option (defaults to its own label). */
function optValue(o: OptDef): string {
  if (o && typeof o === "object") return String((o as any).value ?? (o as any).label ?? "");
  return String(o);
}

/** Does a single answer entry carry *anything* the user (or a driver) put in?
 *  Covers chosen options, free text, attachments and an explicit skip — all of
 *  which count as "this question was touched".  An entry that is none of those
 *  is the pristine `useState` initializer, i.e. untouched.  Shared by the
 *  submit-time localStorage reconcile and the empty-answer gate so they can
 *  never disagree about what "answered" means. */
function filledAnswer(a: any): boolean {
  if (!a) return false;
  if (a.skipped === true) return true;
  if (Array.isArray(a.value)) return a.value.length > 0;
  if (String(a.value ?? "").trim()) return true;
  if (String(a.other ?? "").trim()) return true;
  if (a.attachments && a.attachments.length) return true;
  return false;
}

/** Reconcile a live `answers` map against the durable localStorage copy.
 *
 *  Root cause this guards against: the host re-mounts a card with a NEW React
 *  key (virtual-list scroll / input+output merge), so the fresh instance's
 *  in-memory `answers` starts from the pristine initializer and never receives
 *  the click the user made on the outgoing instance.  Submitting straight from
 *  that instance ships an all-empty survey the model reads as「用户跳过」— the
 *  reported bug.  Worse, the stale instance's persist effect then writes its
 *  empty answers over the sibling's good copy, silently destroying the choice
 *  the user saw ticked ✓.
 *
 *  Policy — the `touched` set is what makes this safe:
 *    • a key THIS instance has never written  → adopt the persisted entry when
 *      it is filled (a sibling recorded the real interaction; this instance
 *      simply has no information for the key);
 *    • a key this instance HAS written        → live always wins, so a
 *      deliberate deselect / clear is never resurrected from storage. */
function reconcileWithPersisted(
  live: Record<string, QA>, persistedRaw: any, touched?: Set<string>,
): Record<string, QA> {
  const out: Record<string, QA> = { ...live };
  if (!persistedRaw || typeof persistedRaw !== "object") return out;
  Object.keys(persistedRaw).forEach((k) => {
    if (touched && touched.has(k)) return;   // edited here → we know best
    // Only adopt into a key this instance actually HAS (as an empty entry).
    // Keys deliberately deleted here (showIf re-hiding after a new selection)
    // must NOT be resurrected from storage — that would submit answers for
    // questions the current flow no longer even shows.
    if (!Object.prototype.hasOwnProperty.call(out, k)) return;
    const p = persistedRaw[k];
    if (!p || typeof p !== "object") return;
    if (!filledAnswer(out[k]) && filledAnswer(p)) out[k] = { ...p };
  });
  return out;
}

/** Recommended option values for a question, as the MODEL declared them.
 *
 *  The model marks its recommendation while *authoring* the questionnaire via
 *  the optional `recommended` field (a string for single/text, an array for
 *  multi).  This is deliberately a QUESTION-level field, never a property of
 *  `options`: the backend joins options with `'、'.join(options)`, so turning
 *  an option into an object would raise TypeError and fail the whole call.
 *
 *  Tolerant by design — accepts a single string, an array, or the
 *  single-element shorthand, and matches both option labels and values.
 */
function questionRecommended(q: any): string[] {
  if (!q || typeof q !== "object") return [];
  const raw = (q as any).recommended !== undefined
    ? (q as any).recommended
    : (q as any).ai_recommended;      // tolerated alias
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .map((x: any) => String(x === undefined || x === null ? "" : x).trim())
    .filter((s: string) => s.length > 0);
}

/** Pick the cached analysis choice that belongs to ONE question.
 *
 *  ★ 为什么不能简单地取 `per_question[0]`：缓存是按【可见位置】索引的
 *  （`qResultsRef[visStep]`），而 `per_question[i].index` 是【真实题号】。
 *  一旦问卷含 `showIf` 隐藏题，可见列表被收窄，两个编号空间就错位 ——
 *  取 `[0]` 会把别的题的结论填到当前题上。
 *
 *  真机复现（2026-11-05）：3 题（单选/单选/问答）切「自动分析」后提交体是
 *  `q0="乙" q1="丁" q2="乙"`，问答题被填成第一题的选项值。
 *
 *  匹配规则：
 *    ① 优先按真实题号精确匹配 `p.index === realIdx`；
 *    ② 长度恰为 1 时允许取那一条 —— 题级分析（`question_index` 有值）后端
 *       只返回一题，此时它就是本题；
 *    ③ 其余情况**返回空**：宁可不用缓存（该题按未作答/跳过处理），
 *       也绝不填错。填错比填空更难被发现。
 */
function choiceForQuestion(envelope: any, realIdx: number): string {
  if (!envelope || typeof envelope !== "object") return "";
  const per = Array.isArray(envelope.per_question) ? envelope.per_question : [];
  if (!per.length) return "";
  const mine = per.find((p: any) => Number(p && p.index) === Number(realIdx))
    || (per.length === 1 ? per[0] : null);
  if (!mine) return "";
  return String(mine.choice === undefined || mine.choice === null ? "" : mine.choice).trim();
}

/** True when `opt` is (one of) the model-declared recommendation(s).
 *
 *  #1: matching is deliberately tolerant.  A model that meant to mark an
 *  option can miss by whitespace, by wrapping the option in markdown emphasis
 *  (`**全部**`), by appending a trailing explanation, or by quoting only the
 *  leading clause of a long prose option.  Any of those silently dropped the
 *  badge — the reported「某些情况下没有出现 AI 推荐标记」.  So besides the exact
 *  and prefix-stripped forms we also accept:
 *    • equal after stripping markdown emphasis / surrounding quotes / spaces;
 *    • one is a substring of the other (min length guard so tiny shared tokens
 *      like「是」never cause a false badge).
 */
function isRecommendedOption(q: any, opt: OptDef, recs: string[]): boolean {
  if (!recs.length) return false;
  const canon = (s: string) => String(s || "")
    .replace(/^\s*推荐\s*[·:：\-]\s*/, "")   // 「推荐 · 乙」前缀
    .replace(/[*_`"'\u300c\u300d\u300e\u300f]/g, "")  // markdown 强调 / 引号
    .replace(/\s+/g, "")
    .trim();
  const val = optValue(opt);
  const lab = optLabel(opt);
  const cVal = canon(val);
  const cLab = canon(lab);
  return recs.some((r) => {
    const cR = canon(r);
    if (!cR) return false;
    if (r === val || r === lab) return true;          // exact (fast path)
    if (cR === cVal || cR === cLab) return true;       // normalised equal
    // substring fallback — guard against trivial 1-char overlaps.
    const min = Math.min(cR.length, cVal.length, cLab.length);
    if (min >= 4) {
      if (cR.length >= 4 && (cVal.includes(cR) || cR.includes(cVal))) return true;
      if (cR.length >= 4 && (cLab.includes(cR) || cR.includes(cLab))) return true;
    }
    return false;
  });
}

/** Resolve a question's type, tolerating an omitted `type` field.
 *
 *  The model regularly calls the tool without `type` (optional in the schema)
 *  while still sending `options`.  Mirroring the backend's `infer_qtype`, so
 *  the card and the analyser can never classify the same question differently:
 *  options present → choice question (`multi` when `multiple` is set, else
 *  `single`); no options → free text. */
function qType(q: QDef | null | undefined): "single" | "multi" | "text" {
  const declared = q && (q as any).type;
  if (declared === "single" || declared === "multi" || declared === "text") return declared;
  if (q && (q.options || []).length) return (q as any).multiple === true ? "multi" : "single";
  return "text";
}

/** Question stem with a positional fallback.
 *
 *  模型确实会**漏写题干**（实测：一份 6 题问卷的 q4/q5 只有 options，连 `title`
 *  键都不存在）。此前渲染直接用 `q.title` → undefined → 卡片上只剩一排选项而没有
 *  题目，即用户报的「部分题目缺失题干」。后端 `_build_summary` 早有 `Q{i+1}` 兜底
 *  （那个兜底的存在本身说明这是已知复发问题），前端却没有。
 *  用户裁定 2026-10-23：兜底文案用「第 N 题」。
 *
 *  只影响**显示**：答案键是位置式 `q${index}`，回传数据与推荐匹配都不经过这里。
 */
/** Module-level flag for the「缺题干兜底」setting (c5).
 *
 *  qTitle() is called from the card AND from the read-only history views, some
 *  of which run outside the component (so they have no access to card state).
 *  A module-level switch is the only place that reaches all of them; the card
 *  sets it from the effective config on every render.
 *
 *  Default true = the historical behaviour (fallback to「第 N 题」).
 */
let _fallbackTitle = true;

function qTitle(q: QDef, i: number): string {
  const t = String((q && (q as any).title) || "").trim();
  if (t) return t;
  return _fallbackTitle ? "第 " + (i + 1) + " 题" : "";
}

/** The text shown for an option. */
function optLabel(o: OptDef): string {
  if (o && typeof o === "object") return String((o as any).label ?? (o as any).value ?? "");
  return String(o);
}

/** All chosen tokens of a question: values + labels, plus the raw text. */
function chosenTokens(q: QDef, ans: QA): Set<string> {
  const out = new Set<string>();
  const add = (x: any) => { if (x !== undefined && x !== null && x !== "") out.add(String(x)); };
  const optList = (q.options || []);
  if (qType(q) === "multi") {
    const vals = Array.isArray(ans.value) ? ans.value : [];
    vals.forEach((v) => {
      add(v);
      // map value -> label for tolerance
      const hit = optList.find((o) => optValue(o) === String(v));
      if (hit) add(optLabel(hit));
      if (String(v) === OTHER && ans.other) add(ans.other);
    });
  } else {
    add(ans.value);
    const hit = optList.find((o) => optValue(o) === String(ans.value));
    if (hit) add(optLabel(hit));
    if (String(ans.value) === OTHER && ans.other) add(ans.other);
  }
  return out;
}

function evalCondition(
  cond: string | string[],
  tokens: Set<string>,
): boolean {
  const wanted = Array.isArray(cond) ? cond : [cond];
  // OR across the values of a single key.
  return wanted.some((w) => {
    const s = String(w);
    if (s.startsWith("=")) return tokens.has(s.slice(1));
    if (tokens.has(s)) return true;
    // lenient substring match (both directions), for prose-style options
    for (const t of Array.from(tokens)) {
      if (t && (t.indexOf(s) !== -1 || s.indexOf(t) !== -1)) return true;
    }
    return false;
  });
}

/** Resolve a showIf key ("q0" | question title) to an index, else -1. */
function resolveKey(key: string, questions: QDef[]): number {
  const m = /^q(\d+)$/i.exec(key.trim());
  if (m) {
    const i = parseInt(m[1], 10);
    if (i >= 0 && i < questions.length) return i;
  }
  const byTitle = questions.findIndex((q) => (q.title || "").trim() === key.trim());
  return byTitle;
}

/** Is a question currently visible?  All keys must hold (AND). */
function isVisible(
  idx: number, questions: QDef[], answers: Record<string, QA>,
): boolean {
  const q = questions[idx];
  const cond = q && q.showIf;
  if (!cond || typeof cond !== "object" || !Object.keys(cond).length) return true;
  for (const key of Object.keys(cond)) {
    const ref = resolveKey(key, questions);
    if (ref < 0) continue;                 // unknown reference → don't hide
    const rq = questions[ref];
    if (!rq) continue;
    // If the prerequisite question is itself currently hidden, it was never
    // put to the user — so this condition can never be satisfied.  Hiding
    // must therefore cascade down the chain (L1 off ⇒ L2 hidden ⇒ L3 hidden).
    if (rq.showIf && !isVisible(ref, questions, answers)) return false;
    const ansRef = answers[`q${ref}`];
    if (!ansRef) return false;             // not answered yet → not satisfied
    if (!evalCondition((cond as any)[key], chosenTokens(rq, ansRef))) return false;
  }
  return true;
}

/** Indices of all currently visible questions, in order. */
function visibleIndices(
  questions: QDef[], answers: Record<string, QA>,
): number[] {
  const out: number[] = [];
  questions.forEach((_, i) => { if (isVisible(i, questions, answers)) out.push(i); });
  return out;
}

// ══════════════════════════════════════════════════════════════════
// Parser helpers for the host-provided message payload
// ══════════════════════════════════════════════════════════════════
function parseArgs(node: any): { title?: string; questions?: QDef[] } {
  try {
    const blocks = (node && node.content) || [];
    const raw = blocks[0] && blocks[0].data && blocks[0].data.arguments;
    if (!raw) return {};
    if (typeof raw === "string") return JSON.parse(raw);
    return raw;
  } catch (_) { return {}; }
}

/** Are this card's tool arguments COMPLETE yet?
 *
 *  The host announces a tool call before its arguments exist: the SSE stream
 *  opens with `arguments: ""` and then appends fragments, so the card is
 *  mounted while the JSON is still empty or half-written (`TOOL_CALL_END`
 *  finally delivers the whole string — see runtime/envelope.py, EventType.
 *  TOOL_CALL_START → TOOL_CALL_DELTA → TOOL_CALL_END).
 *
 *  Rendering that intermediate state produced the reported symptom: the card
 *  frame appeared instantly but showed a bogus degenerate page
 *  (「其他意见 1/1」) for however long the model took to stream its questions
 *  (3–10s on a large survey).  We instead show a loading skeleton until the
 *  payload is parseable AND carries its questions.
 *
 *  A genuinely question-less call is NOT a loading state — the middleware
 *  rejects it server-side, and a history card for one must still render — so
 *  this returns true for a parsed object whose `questions` key is present
 *  (even if empty).  Only an unparsable/absent payload counts as "not ready". */
function argsReady(args: { title?: string; questions?: QDef[] }): boolean {
  return Array.isArray(args.questions);
}

/** The tool-call id, used to address exactly this card's pending record. */
function toolCallId(node: any): string {
  try {
    const blocks = (node && node.content) || [];
    const d = blocks[0] && blocks[0].data;
    return (d && d.call_id) || "";
  } catch (_) { return ""; }
}

/** The tool result.  The host puts call and output in the SAME block's
 *  `data` (chat-vendor: FunctionCallOutput(call_id=block.id, output=...)),
 *  so read `content[0].data.output` — not `content[1]`. */
function toolOutputText(node: any): string {
  try {
    const blocks = (node && node.content) || [];
    const d = blocks[0] && blocks[0].data;
    const out = d && d.output;
    if (!out) return "";
    if (typeof out === "string") return out;
    if (Array.isArray(out)) {
      return out.map((b: any) => (b && (b.text || b.content)) || "").join("\n");
    }
    return String(out);
  } catch (_) { return ""; }
}

/** Detect the host's context-scroll pointer stub.
 *
 *  When a session grows, the host replaces old tool results with a short
 *  marker ("[scroll folded] old tool result content cleared; recover with
 *  recall_history(...)", see qwenpaw/agents/context/scroll/manager.py).
 *  That stub must never be rendered as if it were the survey's answer — the
 *  card looks up the real result through `/question-modal/result` instead. */
function isFoldStub(text: string): boolean {
  if (!text) return false;
  return /\[scroll folded\]/.test(text);
}

/** 从工具输出文本里抽出「跳过原因」。
 *
 *  后端现在会把原因写进结果文本（如「系统自动释放（自动推进看门狗）：自动推进
 *  300s 无进展…」），也可能只留旧版的「用户跳过了本次问卷。」。这里两种都认，
 *  并把系统来源与用户来源分开，卡片才不会把系统行为说成用户主动。
 *  只取结果区（末尾）的一行，避免题面/摘要里出现「跳过」字样被误抓。 */
function parseSkipReason(text: string): string {
  if (!text) return "";
  const lines = String(text).split("\n").map((l) => l.trim()).filter(Boolean);
  // 新的写实措辞：整行就是「来源：原因」
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (/系统自动释放|系统自动跳过|问卷已跳过|用户跳过了本次问卷|用户手动释放阻塞|跳过原因/.test(l)
        && !/^\{/.test(l) && !/^\s*"skipped"/.test(l) && l.length < 400) {
      return l.replace(/^【|】$/g, "").trim();
    }
  }
  // 兼容旧版裸 JSON 里的 reason（如 {"skipped": true, "reason": "timeout"}）
  const m = String(text).match(/"reason"\s*:\s*"([^"]{1,120})"/);
  if (m && m[1] && m[1] !== "timeout") return m[1];
  return "";
}

/** Render a stored `/question-modal/result` payload as readable text.
 *
 *  Used when the inline tool output is unusable (folded into a pointer stub
 *  by the host) but the backend still remembers the answer.  Mirrors the
 *  backend's own「【用户提交的问卷答案】」layout so history cards read the
 *  same as freshly submitted ones. */
function formatStoredResult(questions: QDef[], item: any): string {
  if (!item) return "";
  if (item.kind === "skipped" && !item.answers) {
    const by = String(item.skipped_by || "");
    const reason = String(item.skip_reason || "").trim();
    const head = reason
      ? `${by === "watchdog" ? "系统自动释放" : by === "timeout" ? "系统自动跳过" : "已跳过本次问卷"}：${reason}`
      : "已跳过本次问卷。";
    return head + "\n\n" + summarizeQuestions(questions);
  }
  const answers = (item && item.answers) || {};
  const lines: string[] = ["【用户提交的问卷答案】"];
  Object.keys(answers).forEach((key) => {
    const a = answers[key];
    if (!a || typeof a !== "object") return;
    const idx = resolveKey(key, questions);
    const q = idx >= 0 ? questions[idx] : null;
    const label = q
      ? (qType(q) === "single" ? "单选" : qType(q) === "multi" ? "多选" : "问答")
      : "问答";
    const head = q ? qTitle(q, idx) : key;
    let v = a.value;
    if (Array.isArray(v)) v = v.join("、");
    if (a.other) v = (v ? v + "、" : "") + a.other;
    if (a.skipped) {
      // D4：与后端摘要逐字一致（见只读视图处的同一说明）。
      const sb = String((a as any).skipped_by || "");
      const why = sb === "requires_human" ? "（AI 跳过：需人工观察，未交给用户作答）"
        : sb === "no_recommend" ? "（AI 跳过：无可用推荐）"
        : "（用户跳过本题）";
      lines.push(`- ${key} [${label}] ${head}${why}`);
    } else {
      lines.push(`- ${key} [${label}] ${head}：${v === "" || v == null ? "（空）" : v}`);
    }
  });
  if (item.other) lines.push("", `其他意见：${item.other}`);
  return lines.join("\n");
}

/** Ask the backend which pending question belongs to this tool call.
 *
 *  Returns a discriminated result so the caller can tell apart the three
 *  cases that used to be conflated: still pending (`found`), genuinely gone
 *  (`absent`), gone *because the plugin was reloaded* (`orphan`), and we
 *  simply could not reach the backend (`error`).  Only the first two mean
 *  anything about the survey's liveness; an `error` must keep retrying. */
async function resolvePending(
  callId: string, sid: string,
): Promise<{ kind: "found" | "absent" | "orphan" | "error"; data?: PendingItem }> {
  try {
    const params = new URLSearchParams();
    if (callId) params.set("tool_call_id", callId);
    if (sid) params.set("session_id", sid);
    const resp = await fetch(apiUrl("/question-modal/resolve") + "?" + params.toString(),
      { headers: authHeaders() });
    if (!resp.ok) return { kind: "error" };
    const d = await resp.json();
    // The backend echoes the chat it bound the survey to — this is the only
    // trustworthy source for session/agent, since the host injects neither.
    if (d) cacheHostContext(d.session_id, d.agent_id);
    if (d && d.found) return { kind: "found", data: d };
    if (d && d.orphan) return { kind: "orphan" };
    return { kind: "absent" };
  } catch (_) { return { kind: "error" }; }
}

/** Was this tool call already answered/skipped? (survives page reload) */
async function fetchStoredResult(callId: string): Promise<any> {
  if (!callId) return null;
  try {
    const resp = await fetch(
      apiUrl("/question-modal/result") + "?tool_call_id=" + encodeURIComponent(callId),
      { headers: authHeaders() });
    if (!resp.ok) return null;
    const d = await resp.json();
    return d && d.found ? d : null;
  } catch (_) { return null; }
}

// ══════════════════════════════════════════════════════════════════
// Attachments
//
// The user asked to be able to drop a file into a survey's「其他」box (each
// question's, plus the final「其他意见」).  Rather than inventing a store we
// reuse the host's own upload endpoint — the very one the composer uses —
// so the size limit (`upload_max_size_mb`) and type handling are, by
// construction, identical to what the input box accepts.  The endpoint
// returns {url, file_name, size}; we send those through with the answer.
// ══════════════════════════════════════════════════════════════════

/** Upload one file via the host endpoint.
 *
 *  Returns a discriminated result instead of `Attachment | null` so the card
 *  can *show* why an upload failed (a transient toast was easy to miss and
 *  left "选了附件但没有附件" with no visible cause). */
async function uploadAttachment(file: File): Promise<
  { ok: true; att: Attachment } | { ok: false; error: string }
> {
  try {
    const fd = new FormData();
    fd.append("file", file);
    // NOTE: no Content-Type header — the browser must set the multipart
    // boundary itself.  Auth headers only.
    const h = authHeaders();
    delete (h as any)["Content-Type"];
    const resp = await fetch(apiUrl("/console/upload"),
      { method: "POST", headers: h, body: fd });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      let msg = "HTTP " + resp.status;
      try { const j = JSON.parse(detail); if (j && j.detail) msg = j.detail; } catch (_) { /* raw */ }
      return { ok: false, error: `${file.name}: ${msg}` };
    }
    const d = await resp.json();
    if (!d || !d.url) return { ok: false, error: `${file.name}: 上传响应缺少 url` };
    return {
      ok: true,
      att: { url: String(d.url), file_name: String(d.file_name || file.name), size: d.size },
    };
  } catch (e: any) {
    return { ok: false, error: `${file.name}: ${(e && e.message) || e}` };
  }
}

// ══════════════════════════════════════════════════════════════════
// Upload plumbing — MODULE scope on purpose
//
// The card lives in the host's virtualised message list and is unmounted
// whenever it scrolls out of view.  Worse, opening the OS file chooser blurs
// the window, and closing it re-focuses, which makes the host re-fetch its
// messages (ui-vendor: refreshOnWindowFocus) and remount every card.
//
// A file <input> *owned by the card* therefore loses its `change` event: by
// the time the user picks a file, that element has been detached and
// React's root-level listener never sees the event — the upload is silently
// never sent (observed: no file ever reached the media directory).
//
// So the input, the in-flight bookkeeping and the hand-off are all kept at
// module scope, where they outlive any single mount.  Picked files are sent
// immediately; the resulting attachments are then either delivered to the
// live card or stashed for the next mount to pick up.
// ══════════════════════════════════════════════════════════════════

const STASH_LS_PREFIX = "qm:v1:stash_att:";
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;      // sane browser-side guard

/** callId → deliver freshly uploaded attachments to the mounted card.
 *  Signature: (attachments, target, key, failures). */
const _attListeners = new Map<
  string,
  (atts: Attachment[], target: string, key: string, failed?: string[]) => void
>();
/** callId → setUploading, so a remount shows the spinner again. */
const _busyListeners = new Map<string, (busy: boolean) => void>();
/** What the currently-open file dialog belongs to. */
let _pendingPick: { callId: string; target: string; key: string } | null = null;
let _uploadBusy = 0;
let _fileInputEl: any = null;

function _notifyBusy(): void {
  const busy = _uploadBusy > 0;
  _busyListeners.forEach((fn) => { try { fn(busy); } catch (_) { /* ignore */ } });
}

/** The single, never-unmounted file input.  Created lazily and parked on
 *  `document.body` so nothing the card does can detach it. */
function getFileInput(): any {
  if (_fileInputEl) return _fileInputEl;
  if (typeof document === "undefined" || !document.createElement) return null;
  let inp: any = null;
  try { inp = document.createElement("input"); } catch (_) { return null; }
  if (!inp) return null;
  try {
    inp.type = "file";
    inp.multiple = true;
    inp.setAttribute("data-qm-file", "true");
    inp.style.display = "none";
  } catch (_) { /* ignore */ }
  inp.onchange = async (e: any) => {
    // Capture the File list FIRST — the element may be re-used before the
    // uploads settle, and `value` must be cleared so the same file can be
    // picked twice in a row.
    let files: File[] = [];
    try { files = Array.from((e && e.target && e.target.files) || []) as File[]; } catch (_) { files = []; }
    try { if (e && e.target) e.target.value = ""; } catch (_) { /* ignore */ }
    const pick = _pendingPick;
    _pendingPick = null;
    if (!pick || !files.length) return;
    await deliverPickedFiles(files, pick.callId, pick.target, pick.key);
  };
  try {
    const parent = document.body || (document as any).documentElement;
    if (parent && typeof parent.appendChild === "function") parent.appendChild(inp);
  } catch (_) { /* ignore */ }
  _fileInputEl = inp;
  return inp;
}

/** Open the OS file dialog on behalf of `callId`. */
function requestFilePick(callId: string, target: string, key: string): void {
  if (!callId) {
    // Same reason as in deliverPickedFiles: with no id the picked file could
    // never be routed back, so refuse up front rather than opening a dialog
    // whose result would be silently dropped.
    toast("error", "附件不可用：本次问卷缺少工具调用标识，请刷新页面后重试。");
    return;
  }
  _pendingPick = { callId, target, key };
  const inp = getFileInput();
  if (inp && typeof inp.click === "function") { try { inp.click(); return; } catch (_) { /* fall through */ } }
  // No clickable element (or click refused): drop the pending pick so a later
  // stray change event cannot deliver files to the wrong card.
  if (!inp) _pendingPick = null;
}

/** Upload every picked file, then route the results to the live card or to
 *  the stash (if the card is between mounts right now). */
async function deliverPickedFiles(
  files: File[], callId: string, target: string, key: string,
): Promise<void> {
  _uploadBusy += 1;
  _notifyBusy();
  const got: Attachment[] = [];
  const failed: string[] = [];
  try {
    for (const f of files) {
      if (f.size && f.size > MAX_UPLOAD_BYTES) {
        failed.push(`${f.name}: 文件过大（上限 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB）`);
        continue;
      }
      const r = await uploadAttachment(f);
      if (r.ok) got.push(r.att);
      else failed.push(r.error);
    }
  } finally {
    _uploadBusy -= 1;
    _notifyBusy();
  }
  const fn = _attListeners.get(callId);
  if (got.length || failed.length) {
    const payload = target === "final" ? "final" : "q";
    if (!callId) {
      // Without a tool-call id there is no card to hand the files to and no
      // stash key the card would ever read back — the files would simply
      // vanish (the old behaviour).  Say so loudly instead: the user must
      // know the attachment was NOT attached.
      toast("error",
        "附件未生效：未能绑定到本次问卷（缺少工具调用标识）。请刷新页面后重试。");
      return;
    }
    if (fn) {
      try { fn(got, payload, key, failed); } catch (_) { /* ignore */ }
    } else if (got.length) {
      // Card is unmounted right now — keep the attachments for its next mount.
      stashAttachments(callId, got, payload, key);
    }
  }
}

/** Park attachments until the card remounts and can consume them. */
function stashAttachments(
  callId: string, atts: Attachment[], target: string, key: string,
): void {
  if (!callId || !atts.length) return;
  try {
    const raw = localStorage.getItem(STASH_LS_PREFIX + callId);
    const cur = raw ? JSON.parse(raw) : [];
    const next = (Array.isArray(cur) ? cur : []).concat(
      atts.map((a) => ({ att: a, target, key })),
    );
    localStorage.setItem(STASH_LS_PREFIX + callId, JSON.stringify(next));
  } catch (_) { /* best effort */ }
}

/** Read (and clear) anything parked for this card. */
function takeStashedAttachments(callId: string): Array<{ att: Attachment; target: string; key: string }> {
  if (!callId) return [];
  try {
    const raw = localStorage.getItem(STASH_LS_PREFIX + callId);
    if (!raw) return [];
    localStorage.removeItem(STASH_LS_PREFIX + callId);
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch (_) { return []; }
}

/** Files from a paste event, mirroring the host's own logic:
 *  prefer clipboardData.files, then fall back to items with kind==="file". */
function pasteFiles(e: any): File[] {
  const dt = e && e.clipboardData;
  if (!dt) return [];
  let files: File[] = [];
  try { files = Array.from(dt.files || []) as File[]; } catch (_) { files = []; }
  if (!files.length) {
    try {
      files = Array.from(dt.items || [])
        .filter((it: any) => it && it.kind === "file")
        .map((it: any) => (it.getAsFile ? it.getAsFile() : null))
        .filter((x: any) => !!x) as File[];
    } catch (_) { files = []; }
  }
  return files;
}

/** Human-readable size (e.g. "1.2 MB"). */
function humanSize(n?: number): string {
  if (!n && n !== 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}

/** Release the *backend* block for this card's survey.
 *
 *  This is the fix for the worst failure mode found in the field: the card
 *  closed itself out (either because the record looked gone, or because the
 *  user pressed「释放本次问卷」) while the agent's Future was still parked, so
 *  the chat answered「A task is already running」forever.  Closing the card is
 *  a UI event; only the backend can unpark the agent.
 *
 *  Preference: /skip by request_id (releases exactly this survey), falling
 *  back to /cancel-session (releases every survey blocking the chat).  A
 *  network error is NOT a release — the caller decides what to do, so we
 *  report the outcome instead of pretending success. */
async function releaseBackend(
  callId: string, sessionId: string,
): Promise<{ ok: boolean; released: boolean; reason: string }> {
  const sid = sessionId || cardSessionId(callId);
  const stored = recallReqId(callId);
  const rid = stored && stored.request_id ? stored.request_id : "";

  if (rid) {
    try {
      const r = await fetch(apiUrl("/question-modal/skip"), {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ request_id: rid, session_id: sid || "" }),
      });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        forgetReqId(callId);
        return {
          ok: true, released: true,
          reason: d && d.orphan ? "orphan" : "skipped",
        };
      }
      // 404 = the record is genuinely gone; nothing is left to release.
      // 403 = session mismatch, so fall through to the session-wide release.
      if (r.status === 404) {
        forgetReqId(callId);
        return { ok: true, released: false, reason: "gone" };
      }
    } catch (_) {
      return { ok: false, released: false, reason: "network" };
    }
  }

  if (sid) {
    try {
      const r = await fetch(
        apiUrl("/question-modal/cancel-session") + "?session_id=" + encodeURIComponent(sid),
        { method: "POST", headers: authHeaders() });
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        const n = d && typeof d.cancelled === "number" ? d.cancelled : 0;
        forgetReqId(callId);
        // n === 0 is a *definitive* answer from the record owner: "no survey
        // of mine blocks this session".  Report it as ok/no-release so the
        // automatic paths converge (nothing left to wait for) — they must NOT
        // escalate to a run-cancelling host stop.  The user-initiated release
        // path reads the same signal and may escalate; see `releaseBlocked`.
        return { ok: true, released: n > 0, reason: n > 0 ? "cancelled" : "none" };
      }
      return { ok: false, released: false, reason: "http " + r.status };
    } catch (_) {
      // A network failure is NOT proof of release; keep the card alive.
      return { ok: false, released: false, reason: "network" };
    }
  }

  return { ok: false, released: false, reason: "no-handle" };
}

/** Last-resort release driven by the host, not by this plugin.
 *
 *  Used when no plugin-side record can be reached (cross-instance reload), so
 *  the chat would otherwise stay blocked forever.  /console/chat/stop cancels
 *  the run itself, which is exactly the escape hatch the user's manual "停止"
 *  button exercises; the host resolves the session id to a chat id for us.
 *
 *  Call this ONLY from an explicit user「释放本次问卷」click: it terminates the
 *  whole run, and the automatic convergence paths cannot distinguish "the
 *  service forgot this survey" from "the user is fine and this card merely
 *  lost its handle". */
async function hostStopFallback(
  sid: string,
): Promise<{ ok: boolean; released: boolean; reason: string }> {
  if (!sid) return { ok: false, released: false, reason: "no-handle" };
  try {
    const r = await fetch(
      apiUrl("/console/chat/stop") + "?chat_id=" + encodeURIComponent(sid),
      { method: "POST", headers: authHeaders() });
    if (!r.ok) return { ok: false, released: false, reason: "http " + r.status };
    const d = await r.json().catch(() => ({}));
    // stopped=true → a run really was cancelled, so the block is gone.
    // stopped=false → no run was active; either way nothing is blocking now.
    return {
      ok: true, released: !!d.stopped,
      reason: d && d.stopped ? "host-stop" : "gone",
    };
  } catch (_) {
    return { ok: false, released: false, reason: "network" };
  }
}

/** Last-resort lookup: ask for *any* pending survey.
 *
 *  Why this exists: the card is addressed by tool-call id, and the backend
 *  echoes session/agent only *after* a successful lookup.  But a card whose
 *  inline call id is missing (host payload shape) and whose host exposes no
 *  session id has literally nothing to query with — /resolve would be called
 *  with no parameters, always answer found:false, and the card would sit
 *  stuck until the rescue banner appeared.  That is exactly the field report.
 *
 *  So when the addressed lookup fails and there is no session handle, fall
 *  back to the global pending list.  If exactly one survey is pending, it can
 *  only be this one; with several we stay hands-off (never guess another
 *  card's survey) but still learn nothing harmful.  Returns null when the
 *  answer is ambiguous, so a wrong survey is never hijacked. */
// REQ-2026-0061 (2026-11-14): fetch the pending list **filtered to this
// card's session** and require exactly one entry there — not one globally.
async function resolveSolePending(sessionId?: string): Promise<PendingItem | null> {
  try {
    // REQ-2026-0061 (2026-11-14): the fallback used to fetch the *global*
    // pending list and required exactly one entry worldwide.  With pending
    // surveys in ≥2 sessions every card's recovery silently died.  The
    // backend already supports per-session filtering (plugin.py get_pending
    // session_id query param), so pass the card's session and judge the
    // count against that filtered set.
    const qs = sessionId ? ("?session_id=" + encodeURIComponent(sessionId)) : "";
    const resp = await fetch(apiUrl("/question-modal/pending") + qs,
      { headers: authHeaders() });
    if (!resp.ok) return null;
    const d = await resp.json();
    const items = (d && d.items) || [];
    if (!Array.isArray(items) || items.length !== 1) return null;
    const only = items[0];
    if (!only || !only.request_id) return null;
    const full = await fetch(
      apiUrl("/question-modal/resolve") + "?request_id="
        + encodeURIComponent(only.request_id),
      { headers: authHeaders() });
    if (!full.ok) return null;
    const r = await full.json();
    if (r) cacheHostContext(r.session_id, r.agent_id);
    return r && r.found ? r : null;
  } catch (_) { return null; }
}

// ══════════════════════════════════════════════════════════════════
// request_id persistence (localStorage)
//
// Why this exists: the card addresses the backend with a request_id that it
// only ever learns from /resolve.  If that lookup fails (transient network
// error, backend restart, timing), the id is lost for the whole page
// lifetime — submit/skip then stall at「问卷尚未就绪」and, since the survey
// blocks with **no timeout** by design, the agent stays parked forever.
// The host then answers every new message in that chat with
//   409 {"detail":"A task is already running for this chat..."}
// i.e. one broken panel locks the entire conversation.
//
// So every successfully-resolved id is mirrored into localStorage keyed by
// the tool-call id, and re-validated on the next mount: we only trust a
// stored id once /resolve confirms it is still pending AND belongs to this
// exact tool call; a stale/foreign id is dropped and re-resolved.
// ══════════════════════════════════════════════════════════════════

const REQID_LS_PREFIX = "qm:v1:reqid:";
/** How long to tolerate "no request_id" before offering self-rescue. */
const STUCK_AFTER_MS = 30000;
// How long a card keeps probing before concluding the survey is gone.  A
// never-seen record may still be racing the backend's create() call, so it
// gets this grace period; a record we *had* and lost converges immediately.
// Kept comfortably above STUCK_AFTER_MS so the「释放本次问卷」button is on
// screen long enough for the user to actually press it.
const GONE_AFTER_MS = 45000;

// ══════════════════════════════════════════════════════════════════
// 后台轮询的网络退避（2026-11-13 用户报障：域名访问被拦截）
//
// 故障：经域名 + 反代访问时，两条循环永不停止 ——
//   · resolve 探测：前 8 次 700ms，之后**每 5 秒一次、永远**
//   · SSE 重连：失败后最长 10 秒一次重试，同样没有终点
// 实测 70 秒打了 36 次（无休止迹象），外推 1 小时约 1100 次。
// 这足以让 WAF/CDN 判定为异常流量并升级封禁，于是「越打越封、越封越打」，
// 最终整个站点无法访问 —— 而局域网直连没有中间层，所以只有域名场景炸。
//
// 修复（用户 2026-11-13 问卷裁定 = 方案C）：
//   阶段1 SLOW：连续失败达阈值 → 转「分钟级低频探活」（保留自愈能力）
//   阶段2 STOP：持续失败超过更长时间 → 彻底停（不再产生任何请求）
// 保留自愈是硬要求：直接删掉会重演「问卷卡死、会话 409 永久锁死」的历史事故。
const NET_FAIL_BEFORE_SLOW = 6;          // 连续失败多少次后转低频
const NET_SLOW_PROBE_MS = 60000;         // 低频探活周期：60 秒一次（用户裁定"1分钟量级"）
const NET_GIVEUP_AFTER_MS = 15 * 60000;  // 持续失败超过 15 分钟 → 彻底停止
const NET_FAST_RETRY_MS = 700;           // 前几次快速重试（保持原手感）
const NET_MAX_FAST_TRIES = 8;

/** 反代/WAF 拦截的特征识别（用户裁定 q2：命中即降级为静默）。
 *
 *  为什么必须识别：被拦截时反代往往**返回 200 但内容是 HTML**（登录页、
 *  WAF 拦截页、跳转页）。只看 `resp.ok` 会把它当成"流已建立"，于是读完
 *  立刻重连 —— 实测该场景 SSE 是 **1 秒一次**，比 502 更凶（12s 内 12 次）。
 */
function looksIntercepted(resp: any): boolean {
  try {
    const ct = String((resp.headers && resp.headers.get
      ? resp.headers.get("content-type") : "") || "").toLowerCase();
    if (ct.indexOf("text/html") >= 0) return true;
    // 限流/风控类状态码，一律按"被拦截"处理
    const st = Number(resp.status || 0);
    if (st === 429 || st === 403 || st === 407 || st === 451) return true;
    return false;
  } catch (_) { return false; }
}

/** 分类一次请求结果，供两条循环统一决定退避节奏。 */
type NetVerdict = "ok" | "blocked" | "fail";
function netVerdict(resp: any): NetVerdict {
  try {
    if (!resp) return "fail";
    if (looksIntercepted(resp)) return "blocked";
    if (!resp.ok) return "fail";
    return "ok";
  } catch (_) { return "fail"; }
}

function forgetReqId(callId: string): void {
  if (!callId) return;
  try { localStorage.removeItem(REQID_LS_PREFIX + callId); } catch (_) { /* ignore */ }
}

/** Bound what we leave behind: an answered survey must not linger in the
 *  browser forever.  Sweeps stale entries on each write (cheap — the key
 *  space is one per tool call). */
function sweepStoredReqIds(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf(REQID_LS_PREFIX) === 0) keys.push(k);
    }
    // Anything older than a week cannot still be blocking a chat: the agent
    // run behind it would have been stopped or the page long since closed.
    const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
    const fresh: string[] = [];
    keys.forEach((k) => {
      let v: any = null;
      try { v = JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { v = null; }
      if (!v || !v.request_id || !v.ts || Date.now() - v.ts > MAX_AGE_MS) localStorage.removeItem(k);
      else fresh.push(k);
    });
    // Hard cap, oldest first, if something is generating calls abnormally.
    const MAX_ENTRIES = 50;
    if (fresh.length <= MAX_ENTRIES) return;
    fresh
      .map((k) => ({ k, ts: (JSON.parse(localStorage.getItem(k) || "{}") || {}).ts || 0 }))
      .sort((a, b) => a.ts - b.ts)
      .slice(0, fresh.length - MAX_ENTRIES)
      .forEach((x) => localStorage.removeItem(x.k));
  } catch (_) { /* best effort */ }
}

function rememberReqId(
  callId: string, requestId: string, sessionId: string, agentId?: string,
): void {
  if (!callId || !requestId) return;
  try {
    localStorage.setItem(REQID_LS_PREFIX + callId, JSON.stringify({
      request_id: requestId,
      session_id: sessionId || "",
      agent_id: agentId || "",
      tool_call_id: callId,
      ts: Date.now(),
    }));
    sweepStoredReqIds();
  } catch (_) {
    // private mode / quota exceeded — persistence is best-effort only; the
    // card still works via the live /resolve lookup.
  }
}

/** Read a stored id, dropping anything that does not belong to this call. */
function recallReqId(callId: string): any {
  if (!callId) return null;
  try {
    const raw = localStorage.getItem(REQID_LS_PREFIX + callId);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!v || !v.request_id || v.tool_call_id !== callId) {
      forgetReqId(callId);
      return null;
    }
    return v;
  } catch (_) { return null; }
}

// ══════════════════════════════════════════════════════════════════
// Card-state persistence (localStorage)
//
// Why this exists: every bit of the card's own progress lived in React
// state only (visStep / answers / finalOther / expanded / answered /
// skippedAll).  The host renders messages in a VIRTUALISED list, so a card
// that scrolls out of view is unmounted and, when it comes back, remounted
// with brand-new state.  The user's half-filled survey then snapped back to
// question 1 with every choice wiped — reported as「只勾了一题没提交，过一会
// 又被打回问卷」and「答完了又发一次问卷」(the answered flag resetting when the
// inline tool output had been folded into a pointer stub).
//
// So the whole interaction state is mirrored into localStorage keyed by the
// tool-call id (a card's stable identity) and restored on mount.  Writes are
// debounced by the caller; reads are best-effort (private mode → no store).
// ══════════════════════════════════════════════════════════════════

const STATE_LS_PREFIX = "qm:v1:state:";

/** Read the persisted interaction state for this card (or null). */
function loadCardState(callId: string): any {
  if (!callId) return null;
  try {
    const raw = localStorage.getItem(STATE_LS_PREFIX + callId);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    return v;
  } catch (_) { return null; }
}

// ══════════════════════════════════════════════════════════════════
// 多标签页协调（FIX-2，2026-11-05）
//
// 问题现场：同一会话在两个标签页打开 → 两个卡片实例共用同一条
// `qm:v1:state:<call_id>` 记录，各自的全量写回互相覆盖；同时两边都在执行
// 自动推进（effect 循环），于是都在 setAnswers、都在 submit → 用户看到的是
// 「问卷在推荐和自动之间不停切换」。实测证据：A 选「甲」→ B 改「乙」→
// A 回前台看到的是「乙」。
//
// 三层解法：
//   ① 每次写入带 `origin`（本标签页 id）→ 收到 storage 事件时能识别「是我
//      自己写的」，绝不回写（否则两标签页乒乓）。
//   ② 自动推进用 localStorage 租约独占：同一 call_id 只有一个标签页驱动，
//      其余的退化为只读视图（用户裁定 q1=甲）。
//   ③ 可见性变化 / 收到别处配置写入时重读 `/effective-config`，让本页跟上
//      最新的 mode（此前只在挂载时读一次，另一页改了模式本页不知道）。
// ══════════════════════════════════════════════════════════════════

/** 本标签页的随机标识。sessionStorage 保证「每个标签页一份、刷新不变」——
 *  用 localStorage 会让所有标签页共用一个 id，就失去了区分能力。 */
function tabId(): string {
  try {
    let v = sessionStorage.getItem("qm:v1:tab");
    if (!v) {
      v = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      sessionStorage.setItem("qm:v1:tab", v);
    }
    return v;
  } catch (_) {
    return "tab-anon";     // sessionStorage 不可用 → 退化为单标签语义
  }
}
const MY_TAB = tabId();

/** 其它页面写入了本卡的会话偏好（不是本页写的）时触发一次重读。 */
const SESSION_PREFS_KEY = "qm:v1:sessionprefs-ping";

/** 时间策略暂停/恢复的同页通知（2026-11-30）。
 *  storage 事件只在**别的**标签页触发，而设置面板与问卷卡片通常在同一个
 *  标签页，所以用 CustomEvent 做同页广播；跨标签页另走 localStorage。
 *  收到后卡片重拉 /effective-config，切到暂停回落模式或恢复策略模式。 */
const SCHEDULE_PAUSE_EVENT = "qm:schedule-pause-changed";

// ── 阶段 1（2026-11-07）：驱动租约整段删除 ──────────────────────────
//
// 旧方案用一个 localStorage 租约在同一份问卷的多个标签页之间选「唯一驱动者」，
// 抢不到的降级成只读视图。用户裁定它是治标而非治本：
//   「根本在于当前是基于前端推进，而不是后端推进……因为同时开同一个会话导致
//     竞争的情况，应该是基于后端运行的同一个结果，而不是前端 2 者都在抢占」
//
// 现在后端持有唯一 state，前端操作走 POST /survey-action 由后端幂等裁决，
// 所以不需要互斥，也不需要 TTL / 续租 / 崩溃接管这一整套脚手架。

/** Merge a partial state into the persisted entry for this card.
 *
 *  `origin` 记录是哪个标签页写的。跨标签页的 storage 事件处理用它识别
 *  「这是我自己的写入」并跳过——不回写是对抗来回覆盖（乒乓）的关键。 */
function mergeCardState(callId: string, patch: Record<string, any>): void {
  if (!callId) return;
  try {
    const cur = loadCardState(callId) || {};
    const next = { ...cur, ...patch, ts: Date.now(), origin: MY_TAB };
    localStorage.setItem(STATE_LS_PREFIX + callId, JSON.stringify(next));
    sweepStoredStates();
  } catch (_) { /* best effort — quota / private mode */ }
}

function forgetCardState(callId: string): void {
  if (!callId) return;
  try { localStorage.removeItem(STATE_LS_PREFIX + callId); } catch (_) { /* ignore */ }
}

/** Keep the state store bounded: drop entries older than a week and cap the
 *  total count (the key space is one entry per card, so this is cheap). */
function sweepStoredStates(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.indexOf(STATE_LS_PREFIX) === 0) keys.push(k);
    }
    const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
    const fresh: string[] = [];
    keys.forEach((k) => {
      let v: any = null;
      try { v = JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { v = null; }
      if (!v || !v.ts || Date.now() - v.ts > MAX_AGE_MS) localStorage.removeItem(k);
      else fresh.push(k);
    });
    const MAX_ENTRIES = 80;
    if (fresh.length <= MAX_ENTRIES) return;
    fresh
      .map((k) => ({ k, ts: (JSON.parse(localStorage.getItem(k) || "{}") || {}).ts || 0 }))
      .sort((a, b) => a.ts - b.ts)
      .slice(0, fresh.length - MAX_ENTRIES)
      .forEach((x) => localStorage.removeItem(x.k));
  } catch (_) { /* best effort */ }
}

/** Ask the backend about a *known* request_id.
 *  Distinguishes "not pending" from "could not tell" so a network blip
 *  never throws away a possibly-good id. */
async function checkPendingById(
  requestId: string,
): Promise<{ kind: "found" | "absent" | "orphan" | "error"; data?: any }> {
  try {
    const resp = await fetch(
      apiUrl("/question-modal/resolve") + "?request_id=" + encodeURIComponent(requestId),
      { headers: authHeaders() });
    if (!resp.ok) return { kind: "error" };
    const d = await resp.json();
    if (d) cacheHostContext(d.session_id, d.agent_id);
    if (d && d.found) return { kind: "found", data: d };
    if (d && d.orphan) return { kind: "orphan" };
    return { kind: "absent" };
  } catch (_) { return { kind: "error" }; }
}

/** Human-readable summary of submitted answers (visible questions only). */
function formatAnswers(
  questions: QDef[], answers: Record<string, QA>, other: string,
  finalOtherAtt?: Attachment[],
): string {
  const lines: string[] = ["【用户提交的问卷答案】"];
  const vis = new Set(visibleIndices(questions, answers));
  questions.forEach((q, i) => {
    if (!vis.has(i)) return;                // hidden → never submitted
    const a = answers[`q${i}`];
    if (!a) return;
    let v: any = a.value;
    if (Array.isArray(v)) {
      v = v.filter((x) => x !== OTHER)
        .map((x) => { const hit = (q.options || []).find((o) => optValue(o) === String(x)); return hit ? optLabel(hit) : x; })
        .join("、");
    } else {
      const hit = (q.options || []).find((o) => optValue(o) === String(v));
      if (hit) v = optLabel(hit);
      if (String(a.value) === OTHER) v = "";
    }
    const label = qType(q) === "single" ? "单选" : qType(q) === "multi" ? "多选" : "问答";
    // Mirror the backend rendering: an unanswered (skipped) question is shown
    // explicitly so the read-only view matches what the model received.
    // Note: choosing "其他" + typing a note leaves `value` empty but is NOT a
    // skip — only a fully empty answer (or an explicit skip) counts.
    const hasText = !!String(v || "").trim() || !!String(a.other || "").trim()
      || !!(a.attachments && a.attachments.length);
    // Mirror the backend rendering.  #5: an EMPTY answer the user merely
    // stepped past (clicked 下一步 without choosing) is「未作答」— NOT a skip.
    // Only an explicit per-question skip (跳过本题 / driver skip) reads as
    // 「用户跳过本题」.  Conflating the two made "next question" look like a
    // skip, which is what the user objected to.
    // D4（用户裁定 2026-11-07 q3）：跳过有三种来源，措辞必须分开。
    // 原先任何 skipped 都写「用户跳过本题」，于是 AI 自动跳过观察题会被读成
    // "用户主动放弃了这题"——事实相反：用户**根本没被问过**。必须与后端
    // `_format_answer_for_llm` 保持逐字一致，否则卡片显示与回传摘要会打架。
    const skipBy = String((a as any).skipped_by || "");
    const shown = !a.skipped ? (!hasText ? "（未作答）" : v)
      : skipBy === "requires_human" ? "（AI 跳过：需人工观察，未交给用户作答）"
      : skipBy === "no_recommend" ? "（AI 跳过：无可用推荐）"
      : "（用户跳过本题）";
    let line = `- q${i} [${label}] ${shown}`;
    if (a.other && !a.skipped) line += `（其他：${a.other}）`;
    if (a.attachments && a.attachments.length) {
      line += `（附件：${a.attachments.map((f) => f.file_name).join("、")}）`;
    }
    lines.push(line);
  });
  if (other) lines.push(`- 其他意见：${other}`);
  if (finalOtherAtt && finalOtherAtt.length) {
    lines.push(`- 其他意见附件：${finalOtherAtt.map((f) => f.file_name).join("、")}`);
  }
  return lines.join("\n");
}

/** 提交前的最后一道防线：清掉「选了普通选项却还带着『其他』文字/附件」的残留。
 *
 *  ## 为什么需要它（2026-11-14 用户报障）
 *  「点了其他、填了文字，然后改选普通选项，提交后答案里还有其他文字」
 *  —— 根因是若干 setAns 路径只改 `value` 没清 `other`（单选 toggle 最典型，
 *  多选当时已清）。改动点已逐个补齐，但这个组合一旦落到 payload 里，
 *  模型看到的是「用户选了甲，还补充了这句话」，属于**凭空捏造用户表达**，
 *  比丢一个字段严重得多。
 *
 *  所以不依赖「所有写入点都不出错」，而是在**唯一出口**再兜一次：
 *  只要 `value` 不是「其他」哨兵（或为空），`other` 与挂在它下面的附件
 *  一律视为失效。多选只要不含 `__other__` 同样清。
 *
 *  纯函数、幂等，不影响合法场景：只有真的选了「其他」的答案会保留文字。
 */
function sanitizeOther(ans: Record<string, QA>): Record<string, QA> {
  const next: Record<string, QA> = {};
  Object.keys(ans || {}).forEach((k) => {
    const a = ans[k];
    if (!a || typeof a !== "object") { next[k] = a; return; }
    const v = (a as any).value;
    const usesOther = Array.isArray(v)
      ? v.length === 1 && v[0] === OTHER      // 多选互斥：仅「只选了其他」才保留文字
      : String(v ?? "") === OTHER;
    if (usesOther) { next[k] = a; return; }   // 真的选了「其他」→ 原样保留
    next[k] = { ...a, other: "", attachments: [] };
  });
  return next;
}

// ══════════ 可选题判定与补写（2026-11-17，REQ-2026-0072）══════════
//
// boss 原话：「某些问卷（非最后一题）的填空题，题目明明写着可为空跳过，
// 但是实际因为必填门禁，是无法提交，导致题目与实际相悖」
//
// ★★ 词表与优先级必须与后端 `recommend.py:is_optional()` 完全一致 ★★
//    否则自动模式（后端 runner）与手工模式（前端闸门）会对同一份问卷
//    给出不同的必填集合（契约 AC-8）。
//
// 判定优先级（契约 OPTIONAL_FIELD_CONTRACT v1.1，不可变更）：
//   1. optional === false → 必填（显式字段压过一切文案）
//   2. optional === true  → 可选（字段优先是双向的，不因真假而不同）
//   3. 题干命中反向词表   → 必填（字段缺省时才看文案；反向豁免优先）
//   4. 题干命中可选词表   → 可选
//   5. 以上均未命中       → 必填（默认从严）
const OPT_REVERSE_WORDS = ["必须", "务必", "不得为空", "不能为空"];
const OPT_WORDS = ["可为空", "可留空", "选填", "可选", "非必填"];

function isOptionalQ(q: any): boolean {
  if (!q || typeof q !== "object") return false;
  if (q.optional === false) return false;   // 显式必填，压过文案
  if (q.optional === true) return true;     // 显式可选，同样压过文案
  const title = String(q.title || "");
  if (!title) return false;
  if (OPT_REVERSE_WORDS.some((w) => title.indexOf(w) !== -1)) return false;
  return OPT_WORDS.some((w) => title.indexOf(w) !== -1);
}

/** 给「留空的可选题」补写 skipped_by="optional"（契约 §3.0 第①步）。
 *
 *  ★ 为什么必须有这一步：实测 `authoritativeAnswers()` 原本只做
 *    `sanitizeOther(reconcileWithPersisted(...))` —— 合并已答与持久化缓存，
 *    **从不遍历可见题补空条目**；后端 `/answer` 也零校验（missing/required/
 *    未作答 命中全为 0）。不补写的话，契约 AC-1「回传含 skipped_by:optional」
 *    永远不会成立（需求评审 R-3 抓到的缺口）。
 *
 *  ★ 两条硬约束：
 *    1. **只补当前可见的题** —— 否则 showIf 隐藏的题会被写入跳过条目，
 *       回传里凭空多出用户从未见过的题（AC-9）。
 *    2. **只补可选题** —— 必填题留空仍要被闸门拦；给它补 skipped 会让闸门
 *       形同虚设。
 *
 *  纯函数、幂等：已有任何答案痕迹（value/other/attachments/skipped）的题不动。
 */
function fillOptionalSkips(
  questions: any[], ans: Record<string, QA>,
): Record<string, QA> {
  const out: Record<string, QA> = { ...(ans || {}) };
  let vis: number[] = [];
  try {
    vis = visibleIndices(questions, out);
  } catch (_) {
    return out;   // 可见性计算异常时不补写（宁可少写，不可写错）
  }
  vis.forEach((i) => {
    const q = questions[i];
    if (!isOptionalQ(q)) return;             // 必填题不补
    const key = `q${i}`;
    const cur = out[key];
    // 已有痕迹（含显式跳过）→ 不动，避免覆盖用户/驱动的真实意图
    if (cur && (cur.skipped === true || filledAnswer(cur))) return;
    const qt = qType(q);
    out[key] = {
      type: qt,
      value: (qt === "multi" ? [] : "") as any,
      other: "",
      skipped: true,
      skipped_by: "optional",
    } as QA;
  });
  return out;
}

/** Compact question list, used when a skipped survey is expanded. */
function summarizeQuestions(questions: QDef[]): string {
  return questions.map((q, i) => {
    const label = qType(q) === "single" ? "单选" : qType(q) === "multi" ? "多选" : "问答";
    const opts = (q.options || []).map(optLabel).join("、");
    return `${i + 1}. [${label}] ${qTitle(q, i)}${opts ? "（" + opts + "）" : ""}`;
  }).join("\n");
}

/** A small「 附件」control plus the chips of already-uploaded files.
 *
 *  Deliberately a plain render *function*, not a component: the card's
 *  host-facing tree is inspected as-is by the headless harness (which does
 *  not execute nested components), so keeping it inline makes the attachment
 *  path observable in tests.  The file input itself is NOT here — it lives at
 *  module scope so it survives the card being remounted (see getFileInput). */
function AttachRow(props: {
  R: any; files: Attachment[]; disabled?: boolean; uploading?: boolean;
  error?: string; key?: string;
  onPick: () => void;
  onRemove: (i: number) => void;
}): any {
  const { R, files, disabled, uploading, error, onPick, onRemove } = props;

  const chip: any = {
    display: "inline-flex", alignItems: "center", gap: 4,
    maxWidth: 220, padding: "2px 6px 2px 8px", borderRadius: 6,
    fontSize: 12, lineHeight: 1.4,
    background: "var(--app-surface-subtle, rgba(127,127,127,0.07))",
    border: "1px solid var(--app-border-subtle, rgba(127,127,127,0.22))",
    color: "var(--app-text-secondary, inherit)",
  };
  const pick: any = {
    display: "inline-flex", alignItems: "center", gap: 4,
    height: 26, padding: "0 10px", fontSize: 12, borderRadius: 6,
    cursor: disabled || uploading ? "default" : "pointer",
    background: "transparent",
    border: "1px dashed var(--app-border-strong, rgba(127,127,127,0.45))",
    color: "var(--app-text-secondary, inherit)",
    opacity: disabled || uploading ? 0.6 : 1,
  };

  return R.createElement("div", {
    style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 6 },
  },
    files.map((f, i) => R.createElement("span", { key: "att" + i, style: chip },
      R.createElement("span", {
        style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
        title: f.file_name,
      }, f.file_name + (f.size ? "（" + humanSize(f.size) + "）" : "")),
      R.createElement("span", {
        style: { cursor: "pointer", opacity: 0.7, padding: "0 2px" },
        title: "移除附件",
        onClick: () => { if (!disabled) onRemove(i); },
      }, "×"))),
    R.createElement("button", {
      type: "button", disabled: disabled || uploading, style: pick,
      title: "与输入框相同的附件限制（也可直接粘贴）",
      onClick: onPick,
    }, uploading ? "上传中…" : ["附件 ", svgIcon(R, "attach", "currentColor", 13)]),
    error ? R.createElement("span", {
      "data-qm-att-error": "true",
      style: { fontSize: 12, color: "var(--app-danger-text, #d4380d)", maxWidth: 320 },
    }, "附件失败：" + error) : null);
}

// ══════════════════════════════════════════════════════════════════
// Analysis UI — capsule model picker, AI/manual switch, view button
// ══════════════════════════════════════════════════════════════════

/** A compact model "capsule" button that opens a picker of providers/models.
 *  Visually modelled on the host's own LLM pill (and prompt-forge's capsule):
 *  one pill showing the current model, tinted by free/paid.
 *
 *  Deliberately HOOK-FREE: it is invoked as a plain function from the card
 *  body (the harness's fake React does not execute nested components), so its
 *  open/tab state lives in the parent.  Adding useState here would break
 *  React's rules of hooks, because the card's loading skeleton renders a
 *  different number of components than its ready state. */
/** Model capsule — visual language mirrored from prompt-forge's llmPill.
 *
 *  Deliberately hook-free (the card invokes it as a plain function), so the
 *  popover's open state and the paid/free tab are passed in by the caller.
 *
 *  What made prompt-forge read as「更清晰」, and is replicated here:
 *  - the pill itself stays NEUTRAL and carries only a small status dot
 *    (green = free, amber = paid) instead of dyeing its whole border;
 *  - the tab bar shows the per-tab model COUNT (付费  12 / 免费  5);
 *  - models are GROUPED BY PROVIDER with a dim header + count, instead of a
 *    flat "model · provider" list;
 *  - the selected row gets a 3px accent bar + selected background.
 */
function ModelCapsule(props: {
  /** 服务端说「这个 model_id 是跟随当前对话模型得来的」，纯展示用。 */
  followActive?: boolean;
  R: any; providers: any[]; modelId: string;
  onChange: (id: string) => void; disabled?: boolean;
  open: boolean; onOpenChange: (v: boolean) => void;
  tab: "paid" | "free"; onTabChange: (t: "paid" | "free") => void;
}): any {
  const { R, providers, modelId, onChange, disabled,
          open, onOpenChange, tab, onTabChange } = props;
  const antd = antdLib();
  const Popover = antd.Popover;

  // Flatten to {providerId, providerName, modelId, modelName, free}.
  const flat: any[] = [];
  providers.forEach((p: any) => {
    [...(p.models || []), ...(p.extra_models || [])].forEach((m: any) => {
      flat.push({
        providerId: p.id, providerName: p.name || p.id,
        modelId: m.id, modelName: m.name || m.id, free: !!m.is_free,
      });
    });
  });
  const cur = flat.find((x) => `${x.providerId}:${x.modelId}` === modelId);
  const label = cur ? cur.modelName : (modelId || "选择模型");
  // 2026-11-04 用户裁定：不再显示「跟随当前对话模型」前缀，直接显示实际模型。
  // 服务端已把「未配置」解析成当前会话真实模型，胶囊直接呈现它，与用户
  // 在宿主模型选择器里看到的名称一致。
  const capsuleTitle = label;
  // Status dot only — the pill stays neutral so long model names stay legible.
  const dotColor = cur
    ? (cur.free ? "var(--app-success-text, #389e0d)" : "var(--app-warning-text, #d46b08)")
    : "var(--app-text-tertiary, rgba(0,0,0,0.25))";

  const pillStyle: any = {
    display: "inline-flex", alignItems: "center", gap: 4,
    height: 22, padding: "1px 8px", boxSizing: "border-box",
    borderRadius: 999, fontSize: 12, lineHeight: "1",
    border: "1px solid var(--app-border-subtle, rgba(0,0,0,0.15))",
    background: "var(--app-bg-container, rgba(127,127,127,0.04))",
    color: "var(--app-text, inherit)",
    cursor: disabled ? "default" : "pointer",
    maxWidth: 170, overflow: "hidden", whiteSpace: "nowrap",
  };

  const freeCount = flat.filter((x) => x.free).length;
  const paidCount = flat.length - freeCount;

  // Provider groups for the active tab (order preserved, empty groups dropped).
  const groups: any[] = [];
  providers.forEach((p: any) => {
    const ms = [...(p.models || []), ...(p.extra_models || [])]
      .map((m: any) => ({
        providerId: p.id, providerName: p.name || p.id,
        modelId: m.id, modelName: m.name || m.id, free: !!m.is_free,
      }))
      .filter((x: any) => (tab === "free" ? x.free : !x.free));
    if (ms.length) groups.push({ id: p.id, name: p.name || p.id, models: ms });
  });

  const tabBtn = (t: "paid" | "free", text: string) =>
    R.createElement("button", {
      key: t, type: "button",
      style: {
        flex: 1, textAlign: "center", padding: "5px 12px", border: "none",
        borderRadius: 4, fontSize: 12, cursor: "pointer",
        background: tab === t ? "var(--app-bg-container, #fff)" : "transparent",
        color: tab === t
          ? "var(--app-text, inherit)" : "var(--app-text-secondary, inherit)",
        fontWeight: tab === t ? 600 : 400,
        boxShadow: tab === t ? "0 1px 2px rgba(0,0,0,0.05)" : "none",
        whiteSpace: "nowrap", fontFamily: "inherit",
      },
      onClick: () => onTabChange(t),
    }, text);

  const content = R.createElement("div", {
    style: { width: 268, maxHeight: "min(60vh, 340px)", overflowY: "auto", scrollbarWidth: "none" },
  },
    // segmented tab bar
    R.createElement("div", {
      style: {
        display: "flex", gap: 2, padding: 3, margin: "4px 6px 2px",
        borderRadius: 6, boxSizing: "border-box",
        background: "var(--app-surface-subtle, rgba(127,127,127,0.08))",
      },
    },
      tabBtn("paid", ["付费 ", svgIcon(R, "dot", "#ff7f16", 10), " " + paidCount]),
      tabBtn("free", ["免费 ", svgIcon(R, "dot", "#16a34a", 10), " " + freeCount])),
    groups.length
      ? R.createElement("div", null, groups.map((g, gIdx) =>
          // 厂商循环色状态点（蓝 → 橙 → 蓝…），与 prompt-forge 一致
          R.createElement("div", {
            key: g.id,
            style: { marginBottom: 2 },
          },
            R.createElement("div", {
              style: {
                display: "flex", alignItems: "center", gap: 6,
                padding: "6px 12px", fontSize: 11, fontWeight: 600,
                color: "var(--app-text-tertiary, inherit)",
                borderBottom: "1px solid var(--app-border-subtle, rgba(127,127,127,0.18))",
              },
            },
              R.createElement("span", { style: { flex: 1 } }, g.name),
              R.createElement("span", { style: { fontWeight: 400 } }, g.models.length)),
            g.models.map((m: any) => {
              const active = `${m.providerId}:${m.modelId}` === modelId;
              return R.createElement("div", {
                key: `${m.providerId}:${m.modelId}`,
                style: {
                  display: "flex", alignItems: "center", gap: 8,
                  padding: "6px 12px", paddingLeft: 18, cursor: "pointer",
                  borderLeft: "3px solid " + (active
                    ? "var(--app-accent, #ff7f16)" : "transparent"),
                  borderBottom: "1px solid var(--app-border-subtle, rgba(127,127,127,0.12))",
                  background: active ? "var(--app-accent-soft, rgba(22,119,255,0.10))" : "transparent",
                },
                onClick: () => { onChange(`${m.providerId}:${m.modelId}`); onOpenChange(false); },
              },
                R.createElement("span", {
                  style: {
                    width: 6, height: 6, borderRadius: 3, flexShrink: 0,
                    background: gIdx % 2 === 0
                      ? "var(--app-link, #1677ff)" : "var(--app-warning-text, #fa8c16)",
                  },
                }),
                R.createElement("span", {
                  style: {
                    fontSize: 12, flex: 1, overflow: "hidden",
                    textOverflow: "ellipsis", whiteSpace: "nowrap",
                  },
                }, m.modelName));
            }))))
      : R.createElement("div", {
          style: { fontSize: 12, padding: 16, textAlign: "center",
                   color: "var(--app-text-tertiary, inherit)" },
        }, "暂无模型"));

  if (!Popover) {
    // Degrade gracefully if the host ever stops injecting antd.Popover.
    return R.createElement("button", {
      type: "button", style: pillStyle, disabled,
      title: "点按切换下一个模型（无弹层）",
      onClick: () => {
        const nxt = flat.find((x) => `${x.providerId}:${x.modelId}` !== modelId);
        if (nxt) onChange(`${nxt.providerId}:${nxt.modelId}`);
      },
    },
      R.createElement("span", {
        style: { width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: dotColor },
      }),
      R.createElement("span", { style: { overflow: "hidden", textOverflow: "ellipsis" } }, capsuleTitle),
      R.createElement("span", {
        style: { fontSize: 10, color: "var(--app-text-tertiary, inherit)" },
      }, "▾"));
  }
  return R.createElement(Popover, {
    content, trigger: "click", open, onOpenChange,
    placement: "bottomLeft",
  }, R.createElement("button", {
    type: "button", style: pillStyle, disabled,
    title: "选择 AI 分析使用的模型",
  },
    R.createElement("span", {
      style: { width: 6, height: 6, borderRadius: 3, flexShrink: 0, background: dotColor },
    }),
    R.createElement("span", { style: { overflow: "hidden", textOverflow: "ellipsis" } }, capsuleTitle),
    R.createElement("span", {
      style: { fontSize: 10, color: "var(--app-text-tertiary, inherit)" },
    }, "▾")));
}

/** The AI/manual switch rendered as a dropdown capsule (demo v5): one pill
 *  showing the current mode + ▼; clicking opens a small panel listing the
 *  three modes, each with a one-line description, current mode highlighted.
 *  Selecting a mode still calls the SAME onChange the old segmented control
 *  used, so the card's mode logic (applyPrefs / driver reset) is unchanged.
 *
 *  Deliberately HOOK-FREE (invoked as a plain function from the card body —
 *  same reason as ModelCapsule), so the open state lives in the parent and
 *  the outside-click anchor ref is passed in via `popRef`. */
function ModeSwitch(props: {
  R: any; mode: AnMode; onChange: (m: AnMode) => void;
  disabled?: boolean;
  open: boolean; onOpenChange: (v: boolean) => void;
  popRef?: any;
  /** US-012: 下拉面板独立锚点——面板移出触发器小容器（挂 qm-actions 行容器）
   *  后，外部点击关闭需同时判定触发器（popRef）与面板（panelRef）。 */
  panelRef?: any;
}): any {
  const { R, mode, onChange, disabled, open, onOpenChange, popRef, panelRef } = props;
  const LABELS: Record<AnMode, string> = {
    ai: "自动分析", recommend: "只用推荐", manual: "人工",
  };
  // 说明文案取自 boss 已确认的 demo v5（下拉选项第二行）。
  const DESC: Record<AnMode, string> = {
    ai: "每题自动调用模型分析，并自动填入推荐、翻页、提交",
    recommend: "不发模型请求：直接采用出题时已标注的推荐",
    manual: "由你手动作答",
  };
  // 胶囊：与 ModelCapsule 同款形态（h22 / 圆角999 / f12 / 图标+当前模式+▼）。
  const pillStyle: any = {
    display: "inline-flex", alignItems: "center", gap: 4,
    height: 22, padding: "1px 8px", boxSizing: "border-box",
    borderRadius: 999, fontSize: 12, lineHeight: "1",
    border: "1px solid var(--app-border-subtle, rgba(0,0,0,0.15))",
    background: "var(--app-bg-container, rgba(127,127,127,0.04))",
    color: "var(--app-text, inherit)",
    cursor: disabled ? "default" : "pointer",
    maxWidth: 170, overflow: "hidden", whiteSpace: "nowrap",
  };
  // 运行选择 icon（demo v5：三横线列表）。
  const modeIcon = R.createElement("svg", {
    width: 11, height: 11, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
    "aria-hidden": "true", style: { flexShrink: 0 },
  },
    R.createElement("path", { d: "M4 6h16" }),
    R.createElement("path", { d: "M4 12h16" }),
    R.createElement("path", { d: "M4 18h10" }));
  // 下拉选项（demo v5 .mode-opt：主行 + 说明行，当前模式高亮）。
  const modeOpt = (val: AnMode) => {
    const on = mode === val;
    return R.createElement("button", {
      key: val, type: "button", disabled, role: "menuitem",
      className: "qm-mode-opt",
      title: DESC[val],
      onClick: () => { onChange(val); onOpenChange(false); },
      style: {
        display: "block", width: "100%", textAlign: "left",
        cursor: disabled ? "default" : "pointer",
        padding: "7px 9px", borderRadius: 6, border: "none",
        // US-010: 选中项淡 accent 底色（boss 反馈 4：选中项要一眼可辨）；
        // 未选中项保持透明底 + CSS hover 高亮（.qm-mode-opt:hover）。
        background: on ? "var(--app-accent-bg, rgba(255,127,22,0.08))" : "transparent",
        color: on
          ? "var(--app-accent-text, var(--app-accent, #ff7f16))"
          : "var(--app-text-secondary, inherit)",
        fontWeight: on ? 600 : 400,
      },
    },
      R.createElement("div", {
        style: {
          fontSize: 12, display: "flex", alignItems: "center",
          justifyContent: "space-between", gap: 8,
        },
      },
        R.createElement("span", null, LABELS[val]),
        // US-010: 选中项右侧 accent 色 ✓ 勾，强化「当前选中」辨识度。
        on ? R.createElement("span", {
          "aria-hidden": "true",
          style: {
            flex: "none", fontSize: 12, fontWeight: 600,
            color: "var(--app-accent-text, var(--app-accent, #ff7f16))",
          },
        }, "✓") : null),
      R.createElement("div", {
        style: {
          fontSize: 11, marginTop: 1, fontWeight: 400,
          color: "var(--app-text-tertiary, inherit)",
        },
      }, DESC[val]));
  };
  // US-012: 返回结构由「单个 relative 小容器（触发器+面板同挂）」拆为
  // [触发器容器, 弹出面板] 两个兄弟节点——面板改由父级放到 qm-actions 行
  // 容器直下（对齐 demo v5 参照系：absolute top:30 right:0 对齐整行右缘），
  // 移动端 qm-actions 换行后不再随触发器小容器横向漂移导致错位/溢出/被裁。
  // 触发器形态与对外 props 兼容不变；popRef 仍锚触发器，panelRef 锚面板
  // （外部点击关闭双判定，见父级 effect）。
  const modeTrigger = R.createElement("div", {
    key: "qm-mode-trigger", ref: popRef,
    style: {
      position: "relative", display: "inline-flex",
      alignItems: "center", flex: "none",
    },
  },
    R.createElement("button", {
      type: "button", disabled,
      style: pillStyle,
      title: "运行选择：" + LABELS[mode],
      onClick: () => onOpenChange(!open),
    },
      modeIcon,
      R.createElement("span", {
        style: { overflow: "hidden", textOverflow: "ellipsis" },
      }, LABELS[mode]),
      R.createElement("span", {
        style: { fontSize: 10, color: "var(--app-text-tertiary, inherit)" },
      }, "▾")));
  const modePanel = open
    ? R.createElement("div", {
        key: "qm-mode-panel", ref: panelRef,
        role: "menu", className: "qm-hdr-pop",
        style: {
          position: "absolute", top: 30, right: 0, zIndex: 10000,
          // US-014: width 固有宽 + maxWidth 视口-44px 双保险（兼容不支持 CSS
          // min() 的旧 WebView 内核），移动端不溢出屏幕。
          width: "220px",
          maxWidth: "calc(100vw - 44px)",
          padding: 6,
          background: "var(--app-surface-raised, #fff)",
          border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
          borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
        },
      },
        R.createElement("div", {
          style: {
            position: "absolute", top: -5, right: 9, width: 8, height: 8,
            transform: "rotate(45deg)",
            background: "var(--app-surface-raised, #fff)",
            borderLeft: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
            borderTop: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
          },
        }),
        R.createElement("div", {
          style: {
            fontSize: 11, fontWeight: 600, padding: "2px 9px 6px",
            color: "var(--app-text-tertiary, inherit)",
          },
        }, "运行选择"),
        modeOpt("ai"), modeOpt("recommend"), modeOpt("manual"))
    : null;
  return [modeTrigger, modePanel];
}

/** The template picker LIST (US-003): every template (built-ins first) plus a
 *  「管理模板」entry.  Hook-free by design — open/draft state lives in the
 *  parent card.  US-003 removed the always-on header capsule; this list is now
 *  rendered inside the「更多」menu's「选择模板」panel, remaining the single
 *  source of the template-selection UI so 选择/管理模板 functionality is kept. */
function TemplatePickList(props: {
  R: any; templates: any[]; value: string;
  onSelect: (id: string) => void;
  onManage: () => void;
}): any {
  const { R, templates, value, onSelect, onManage } = props;
  return R.createElement("div", {
    style: { width: 240, maxHeight: "min(60vh, 320px)", overflowY: "auto",
             scrollbarWidth: "none" },
  },
    (templates || []).map((t: any) =>
      R.createElement("div", {
        key: t.id,
        style: {
          display: "flex", alignItems: "center", gap: 6,
          padding: "6px 12px", cursor: "pointer",
          borderLeft: "3px solid " + (t.id === value
            ? "var(--app-accent, #ff7f16)" : "transparent"),
          borderBottom: "1px solid var(--app-border-subtle, rgba(127,127,127,0.12))",
          background: t.id === value ? "var(--app-accent-soft, rgba(22,119,255,0.10))" : "transparent",
        },
        // 关闭弹层由调用方负责（本列表只负责选择/管理两个入口语义）。
        onClick: () => onSelect(t.id),
      },
        R.createElement("span", {
          style: { fontSize: 12, flex: 1, overflow: "hidden",
                   textOverflow: "ellipsis", whiteSpace: "nowrap" },
        }, t.name),
        t.builtin
          ? R.createElement("span", {
              style: { fontSize: 10, padding: "0 5px", borderRadius: 3,
                       color: "var(--app-text-tertiary, inherit)",
                       border: "1px solid var(--app-border-subtle, rgba(127,127,127,0.3))" },
            }, "内置")
          : null,
        // US-010: 选中模板行尾 ✓ 勾（accent 色），配合既有选中底色
        // （accent-soft + 左侧 accent 边条），当前选中项一眼可辨。
        t.id === value ? R.createElement("span", {
          "aria-hidden": "true",
          style: {
            flex: "none", fontSize: 12, fontWeight: 600,
            color: "var(--app-accent, #ff7f16)",
          },
        }, "✓") : null)),
    R.createElement("div", {
      style: { padding: "6px 12px", cursor: "pointer", fontSize: 12,
               color: "var(--app-accent, #ff7f16)",
               borderTop: "1px solid var(--app-border-subtle, rgba(127,127,127,0.18))" },
      onClick: () => onManage(),
    }, "＋ 管理模板…"));
}

/** Template library manager: list + create/edit/delete.  Hook-free; all state
 *  (mgrOpen / edit draft) lives in the parent card.
 *
 *  2026-10-15: the panel used to be a `position:fixed` box anchored to the
 *  top-right of the viewport, which sat over the survey and — together with the
 *  template Popover opening downwards — made the long prompt textareas
 *  unreadable ("气泡已经挤入输入框，无法查看具体内容").  Per product decision it
 *  is now a **centered Modal**, fully independent of where the card sits, so
 *  the editing surface has the whole screen.  The `qm-bubble` class reuses the
 *  existing hidden-scrollbar rule.  If the host does not expose `Modal`, fall
 *  back to the old fixed panel so the card never breaks. */
function TemplateManager(props: {
  R: any; open: boolean; templates: any[]; value: string;
  edit: any; onEditChange: (e: any) => void;
  onClose: () => void; onSelect: (id: string) => void;
  onSave: (tpl: any) => void; onDelete: (id: string) => void;
}): any {
  const { R, open, templates, value, edit, onEditChange, onClose, onSelect, onSave, onDelete } = props;
  if (!open) return null;
  const antd = antdLib();
  const { Input, Modal } = antd;
  const panel: any = {
    maxHeight: "60vh", overflowY: "auto",
    background: "var(--app-bg-elevated, #fff)",
    borderRadius: 10, padding: 12, fontSize: 12,
  };
  // Fallback (no host Modal) keeps the old self-contained look: Modal brings
  // its own surface, the inline panel must bring its own.
  if (!Modal) {
    panel.position = "fixed"; panel.right = 24; panel.top = 80; panel.width = 420;
    panel.border = "1px solid var(--app-border-subtle, rgba(0,0,0,0.15))";
    panel.zIndex = 1100; panel.boxShadow = "0 6px 24px rgba(0,0,0,0.18)";
  }
  const rowBtn: any = {
    height: 22, padding: "0 8px", fontSize: 11, borderRadius: 6, cursor: "pointer",
    border: "1px solid var(--app-border-subtle, rgba(0,0,0,0.15))",
    background: "transparent", color: "var(--app-text, inherit)",
  };

  const editing = !!edit;
  const ta = (val: string, onChange: (v: string) => void, rows: number, ph: string) => {
    if (Input && Input.TextArea) {
      return R.createElement(Input.TextArea, {
        value: val, rows, placeholder: ph,
        onChange: (e: any) => onChange(e && e.target ? e.target.value : ""),
      });
    }
    return R.createElement("textarea", {
      value: val, rows, placeholder: ph,
      style: { width: "100%", boxSizing: "border-box", fontFamily: "inherit", fontSize: 12 },
      onInput: (e: any) => onChange(e && e.target ? e.target.value : ""),
      onChange: (e: any) => onChange(e && e.target ? e.target.value : ""),
    });
  };

  const body = R.createElement("div", { style: panel, className: "qm-tpl-mgr qm-bubble",
                                       "data-qm-tpl-mgr": "true" },
    R.createElement("div", {
      style: { display: "flex", alignItems: "center", marginBottom: 8, gap: 8 },
    },
      R.createElement("span", { style: { fontWeight: 600, flex: 1 } },
        editing ? (edit.id ? "编辑模板" : "新建模板") : "模板库（全局共享）"),
      R.createElement("button", { type: "button", style: rowBtn, onClick: onClose }, "关闭")),

    editing
      ? R.createElement("div", null,
          R.createElement("div", { style: { marginBottom: 6 } }, "名称"),
          ta(edit.name || "", (v) => onEditChange({ ...edit, name: v }), 1, "模板名称"),
          R.createElement("div", { style: { margin: "8px 0 6px" } },
            "系统提示词（必须保留 JSON 契约：choice / confidence / reasoning）"),
          ta(edit.system || "", (v) => onEditChange({ ...edit, system: v }), 8, "系统提示词"),
          R.createElement("div", { style: { margin: "8px 0 6px" } },
            "用户提示词模板（占位符：{title} {index} {total} {question} {type} {options} {context}）"),
          ta(edit.user || "", (v) => onEditChange({ ...edit, user: v }), 6, "用户提示词模板"),
          R.createElement("div", { style: { display: "flex", gap: 8, marginTop: 10 } },
            R.createElement("button", {
              type: "button",
              style: { ...rowBtn, borderColor: "var(--app-accent, #ff7f16)",
                       color: "var(--app-accent, #ff7f16)" },
              onClick: () => onSave(edit),
            }, "保存"),
            R.createElement("button", {
              type: "button", style: rowBtn, onClick: () => onEditChange(null),
            }, "取消")))
      : R.createElement("div", null,
          (templates || []).map((t: any) =>
            R.createElement("div", {
              key: t.id,
              style: { display: "flex", alignItems: "center", gap: 6,
                       padding: "6px 4px",
                       borderBottom: "1px solid var(--app-border-subtle, rgba(127,127,127,0.12))" },
            },
              R.createElement("span", { style: { flex: 1, overflow: "hidden",
                                                 textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                t.name + (t.builtin ? "（内置）" : "") + (t.id === value ? " · 使用中" : "")),
              R.createElement("button", {
                type: "button", style: rowBtn, title: "设为本题使用",
                onClick: () => onSelect(t.id),
              }, "选用"),
              R.createElement("button", {
                type: "button", style: rowBtn,
                onClick: () => onEditChange({ id: t.id, name: t.name,
                                              system: t.system, user: t.user }),
              }, "编辑"),
              t.builtin
                ? null
                : R.createElement("button", {
                    type: "button", style: rowBtn,
                    onClick: () => onDelete(t.id),
                  }, "删除")),
          ),
          R.createElement("div", { style: { marginTop: 10 } },
            R.createElement("button", {
              type: "button",
              style: { ...rowBtn, borderColor: "var(--app-accent, #ff7f16)",
                       color: "var(--app-accent, #ff7f16)" },
              onClick: () => onEditChange({ id: "", name: "", system: "", user: "" }),
            }, "＋ 新建模板"))));

  // Centered modal: the editing surface owns the middle of the screen instead
  // of floating over the survey card.  The panel keeps its own header (title +
  // 「关闭」), so the modal chrome is deliberately empty — one title, not two.
  // Mask click / ESC still close it via `onCancel`.  Without host `Modal` the
  // panel renders inline, exactly as before (never break the card).
  if (!Modal) return body;
  return R.createElement(Modal, {
    open: true, centered: true, footer: null, title: null, closeIcon: null,
    onCancel: onClose, destroyOnClose: true,
    width: "min(620px, 92vw)", zIndex: 1200, style: { maxWidth: "92vw" },
    wrapClassName: "qm-tpl-modal",
  }, body);
}

/** The analysis bubble: a button that opens a Popover showing THIS question's
 *  recommendation + markdown reasoning.  Hook-free by design (see
 *  ModelCapsule) — the open flag lives in the parent card.
 *
 *  Interaction contract (per product decision):
 *   • opening the bubble NEVER starts a run — in manual mode the user presses
 *     「开始分析」 inside it (REQ-001), and a finished question is pure viewing
 *     (REQ-002);
 *   • a finished question offers 「重新分析」 at the top, which reruns only this
 *     question with the settings the user last chose (REQ-003). */
function AnalysisBubble(props: {
  R: any; busy: boolean; result: any; error: string;
  mode: AnMode; onRun: () => void; onApply: () => void;
  onCancel?: () => void; onRerun?: () => void;
  disabled?: boolean; children?: any;
  open: boolean; onOpenChange: (v: boolean) => void;
  /** US-013: 面板挂 qm-actions 行容器后，外部点击关闭需同时判定
   *  触发器（popRef）与面板（panelRef）——手法同 ModeSwitch（US-012）。 */
  popRef?: any; panelRef?: any;
}): any {
  const { R, busy, result, error, mode, onRun, onApply, onCancel, onRerun,
          disabled, children, open, onOpenChange, popRef, panelRef } = props;
  const antd = antdLib();
  const Popover = antd.Popover;

  const btn = R.createElement("button", {
    type: "button", disabled, key: "qm-analysis-trigger", ref: popRef,
    style: {
      display: "inline-flex", alignItems: "center", gap: 4,
      height: 24, padding: "0 10px", borderRadius: 12, fontSize: 12,
      border: "1px solid var(--app-accent, #ff7f16)",
      color: "var(--app-accent, #ff7f16)", background: "transparent",
      cursor: disabled ? "default" : "pointer",
    },
    title: mode === "ai"
      ? "查看本题的 AI 分析过程与推荐（已自动分析）"
      : (mode === "recommend"
        ? "查看本题分析；「只用推荐」模式下不会自动调用模型"
        : "查看本题分析：未分析时可在气泡内点「开始分析」"),
    onClick: () => {
      // Viewing only.  Starting a run is an explicit action inside the bubble,
      // so re-opening a finished question can never fire another model call.
      onOpenChange(!open);
    },
  }, busy ? "分析中…" : "查看分析");

  if (!Popover) {
    return R.createElement("div", null, btn,
      result && open ? R.createElement("div", {
        style: { marginTop: 8, fontSize: 12, whiteSpace: "pre-wrap" },
      }, String((result.per_question || []).map((p: any) => p.reasoning).join("\n\n")))
        : null);
  }

  const hasResult = !!(result && (result.per_question || []).length);
  // Small shared button style for the in-bubble actions.
  const actionBtn = (label: string, onClick: () => void, primary?: boolean) => {
    return R.createElement("button", {
      type: "button",
      style: {
        fontSize: 12, height: 28, padding: "0 14px", borderRadius: 8,
        cursor: "pointer",
        border: primary ? "none" : "1px solid var(--app-accent, #ff7f16)",
        background: primary
          ? "linear-gradient(135deg, var(--app-accent, #ff7f16) 0%, "
            + "var(--app-accent-active, #d96a10) 100%)"
          : "transparent",
        color: primary
          ? "var(--app-text-inverse, #fff)"
          : "var(--app-accent, #ff7f16)",
      },
      onClick,
    }, label);
  };

  // US-018: 宽度由外层气泡容器统一控制（min(460px, 90vw)）；body 只负责
  // 高度弹性——flex:1 1 auto + minHeight:0 让内容多时在外层 maxHeight 内滚动、
  // 内容少时气泡随内容变矮（滚动条仍由 .qm-bubble CSS 隐藏，可滚不可见）。
  const body = R.createElement("div", {
    className: "qm-bubble",
    style: { width: "100%", flex: "1 1 auto", minHeight: 0, overflowY: "auto", fontSize: 13 },
  },
    busy
      ? R.createElement("div", {
          style: { padding: 12, display: "flex", alignItems: "center", gap: 10,
                   color: "var(--app-text-tertiary, inherit)" },
        },
          R.createElement("span", null, "正在按六步思维链分析…"),
          onCancel
            ? R.createElement("button", {
                type: "button",
                style: {
                  marginLeft: "auto", fontSize: 11, height: 22, padding: "0 8px",
                  borderRadius: 6, cursor: "pointer",
                  border: "1px solid var(--app-danger-text, #d4380d)",
                  background: "transparent", color: "var(--app-danger-text, #d4380d)",
                },
                // Stops the six-step run server-side (cancels the in-flight
                // model call) instead of only hiding the spinner.
                onClick: () => { try { onCancel(); } catch (_) { /* ignore */ } },
              }, "终止分析")
            : null)
      : null,
    error
      ? R.createElement("div", {
          style: { padding: 8, fontSize: 12, color: "var(--app-danger-text, #d4380d)" },
        }, error)
      : null,
    result
      ? R.createElement("div", null,
          R.createElement("div", {
            style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 8,
                     paddingBottom: 8,
                     borderBottom: "1px solid var(--app-border-subtle, rgba(127,127,127,0.15))" },
          },
            R.createElement("span", { style: { fontSize: 13, fontWeight: 600 } }, "AI 分析结果"),
            R.createElement("span", {
              style: { fontSize: 11, color: "var(--app-text-tertiary, inherit)" },
            }, `${result.model_id || "默认模型"} · ${result.elapsed || 0}s`),
            // Only the answered, non-running state offers the two actions.
            hasResult && !busy
              ? R.createElement("button", {
                  type: "button",
                  style: {
                    marginLeft: "auto", fontSize: 11, height: 22, padding: "0 8px",
                    borderRadius: 6, cursor: "pointer",
                    border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
                    background: "transparent",
                    color: "var(--app-text-secondary, inherit)",
                  },
                  // Reruns THIS question only, reusing the stored preferences
                  // (model / context / parallel) — REQ-003.
                  onClick: () => { try { (onRerun || onRun)(); } catch (_) { /* ignore */ } },
                  title: "只重新分析本题（沿用当前模型与选项设置）",
                }, "重新分析")
              : null,
            hasResult && !busy
              ? R.createElement("button", {
                  type: "button",
                  style: {
                    marginLeft: hasResult ? 6 : "auto", fontSize: 11, height: 22,
                    padding: "0 8px", borderRadius: 6, cursor: "pointer",
                    border: "1px solid var(--app-accent, #ff7f16)",
                    background: "transparent", color: "var(--app-accent, #ff7f16)",
                  },
                  onClick: () => { onApply(); onOpenChange(false); },
                }, "套用推荐")
              : null),
          ((result.per_question || []) as any[]).map((p: any) =>
            R.createElement("div", { key: p.index, style: { marginBottom: 14 } },
              // ── Conclusion first ──
              // The user asked for「结论在上，分析在下」: the recommendation is
              // now a single prominent line, and the six-step reasoning is
              // demoted to the supporting detail underneath it.  Typography for
              // both comes from the .qm-md scale above, so nothing in the bubble
              // is larger/greyer than the survey text anymore.
              R.createElement("div", {
                style: { display: "flex", alignItems: "baseline", gap: 8,
                         flexWrap: "wrap" },
              },
                R.createElement("span", {
                  style: { fontSize: 13, fontWeight: 600, color: "var(--app-text, inherit)" },
                }, p.title),
                p.choice
                  ? R.createElement("span", {
                      style: { fontSize: 13, fontWeight: 600,
                               color: "var(--app-accent-text, var(--app-accent, #ff7f16))" },
                    }, "→ " + p.choice)
                  : null,
                typeof p.confidence === "number"
                  ? R.createElement("span", {
                      style: { fontSize: 11, color: "var(--app-text-tertiary, inherit)" },
                    }, `置信度 ${Math.round(p.confidence <= 1 ? p.confidence * 100 : p.confidence)}%`)
                  : null),
              R.createElement("div", {
                className: "qm-md",
                "data-qm-md": "true",
                style: { marginTop: 4 },
                dangerouslySetInnerHTML: { __html: renderMarkdown(p.reasoning || "") },
              }))))
      : (busy || error ? null
        : R.createElement("div", {
            style: { padding: 16, display: "flex", flexDirection: "column",
                     alignItems: "center", gap: 10 },
          },
            R.createElement("div", {
              style: { fontSize: 12, color: "var(--app-text-tertiary, inherit)" },
            }, mode === "ai"
              ? "本题尚未生成分析。"
              : "本题尚未分析。点击下方按钮，用所选模型分析本题并给出推荐。"),
            // Manual mode: analysis starts on an explicit press — opening the
            // bubble is a read-only action (REQ-001).
            actionBtn("开始分析", () => { try { onRun(); } catch (_) { /* ignore */ } }, true))));
  // The「携带上下文」and 并行/串行 options live in the bubble footer, per the
  // user's request that context use be "放到按钮中".
  // US-016: footer 从 body 内移出、成为弹窗卡直接子节点（flex:none 不参与
  // 伸缩），长分析在 body 内滚动时选项区固定于卡底、始终可见可操作。
  const analysisFooter = R.createElement("div", {
    style: { flex: "none", marginTop: 10, paddingTop: 8, display: "flex", flexWrap: "wrap", gap: 12,
             borderTop: "1px solid var(--app-border-subtle, rgba(127,127,127,0.15))",
             fontSize: 12 },
  }, children);

  // ── US-018: 回退到气泡方式（boss 裁定：弹窗在真宿主仍异常，回退气泡）──
  // 参照 US-012/013 已验证的参照系：面板挂 qm-actions 行容器直下（absolute
  // right:0 对齐整行右缘），卡内事件截断保留（US-017 教训）。
  //
  //  US-019 宽度口径（boss 精确纠正）：**以问卷卡片宽度为基准取 90%，不能用
  // 视口百分比**。原因：气泡是 absolute、right:0 贴的是「按钮所在行」的右缘，
  // 而 qm-actions 行在窄屏换行后并不等于屏幕右缘；用 90vw 会在卡片窄于视口 /
  // 按钮行有偏移时仍然溢出。正解 = width:90% + maxWidth:100%——百分比宽度的
  // 解析基准是**包含块（qm-actions 行容器）的宽度**，而该行受 qm-card 的
  // padding 约束，天然就是「卡片可用宽度」，因此 90% 恒落在卡内、永不溢出。
  // 桌面端仍以 460px 为内容舒适上限（min 取小者）。
  const analysisCard = R.createElement("div", {
    key: "qm-analysis-panel", ref: panelRef,
    role: "dialog", "aria-label": "题目分析", className: "qm-hdr-pop qm-analysis-panel",
    style: {
      position: "absolute", top: 30, right: 0, zIndex: 10000,
      width: "min(460px, 90%)",
      maxWidth: "100%",
      // 高度：自适应且不得溢出视口。气泡 top:30 是相对 qm-actions 定位的，
      // 手机上 qm-actions 换行后自身已偏离视口顶（实测气泡起点 71px），
      // 所以余量不能按「视口顶 + 30」这种假设来算——直接给足安全边界。
      maxHeight: "calc(100vh - 100px)",
      display: "flex", flexDirection: "column",
      padding: 12,
      background: "var(--app-surface-raised, #fff)",
      border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
      borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
    },
    onMouseDown: (ev: any) => { if (ev && ev.stopPropagation) ev.stopPropagation(); },
    onClick: (ev: any) => { if (ev && ev.stopPropagation) ev.stopPropagation(); },
    onKeyDown: (ev: any) => { if (ev && ev.stopPropagation) ev.stopPropagation(); },
  },
    // 气泡小三角：指向触发器方向（右上）。
    R.createElement("div", {
      style: {
        position: "absolute", top: -5, right: 9, width: 8, height: 8,
        transform: "rotate(45deg)",
        background: "var(--app-surface-raised, #fff)",
        borderLeft: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
        borderTop: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
      },
    }),
    body, analysisFooter);
  const analysisPanel = open ? analysisCard : null;
  return [btn, analysisPanel];
}

// ══════════════════════════════════════════════════════════════════
// Card — visual spec mirrored from the host approval card
// ══════════════════════════════════════════════════════════════════

function AskUserCard(props: { data?: any }) {
  const R = host().React;
  const antd = antdLib();
  const { Input, Button } = antd;
  const TextArea = Input.TextArea;

  const node = props.data || {};
  const args = parseArgs(node);
  const callId = toolCallId(node);
  const rawOutput = toolOutputText(node);
  // The host folds old tool results into a pointer stub once the context
  // grows.  Treat that as "no usable inline output" so the card falls back to
  // the backend result instead of rendering the stub as the answer.
  const folded = isFoldStub(rawOutput);
  const outputText = folded ? "" : rawOutput;
  const questions: QDef[] = args.questions || [];
  const title = args.title || "问卷";

  // State saved by a previous mount of this same card.  The host's
  // virtualised message list unmounts a card that scrolls out of view, so
  // without this the survey snapped back to question 1 with every choice
  // wiped (reported as "被打回问卷" / "重发问卷").
  const saved = loadCardState(callId);

  const [answered, setAnswered] = R.useState(
    () => !!(saved && saved.answered) || !!outputText || folded,
  );
  // Text of a result recovered from the backend when the inline output was
  // folded away.  Kept separate from `outputText` so a later successful fetch
  // does not fight with a re-render.
  const [recovered, setRecovered] = R.useState("");
  // The request_id is the ONLY thing submit/skip need, and it used to live in
  // component state alone.  That made it vanish on every remount — and the
  // host remounts this card when the window regains focus (which is exactly
  // what closing the OS file dialog does), so simply opening the attachment
  // picker left「提交」/「跳过」answering「问卷尚未就绪，请稍候」forever.
  //
  // Seed synchronously so the buttons are usable the instant the card paints.
  // Preference order: the verified store (it re-checks the tool_call_id
  // binding in recallReqId) → the card state blob → nothing.
  const [reqId, setReqId] = R.useState<string>(() => {
    const verified = recallReqId(callId);
    if (verified && verified.request_id) return verified.request_id;
    if (saved && typeof saved.reqId === "string") return saved.reqId;
    return "";
  });
  const [visStep, setVisStep] = R.useState(
    () => (saved && typeof saved.visStep === "number" && saved.visStep >= 0 ? saved.visStep : 0),
  );

  // ── 题级用时提示（2026-10-22 五次裁定：每题 60s，切题清零）──
  // 用户原话：「将问卷的阻塞阈值调整为每题，每题阈值设置为 60 秒，超过时才提示，
  // 当前阈值为整个问卷，当前不符合实际体验，如果切换题目则计时清零，重新开始」。
  // 追问三项裁定：q0=作答过程中每题计时、切题/回题都清零；q1=**只提示**，不强制
  // 跳题（与既有「严格闸门」不冲突）；q2=提示形如「本题已超过 60s，可直接跳过或
  // 继续作答」，且**计时停在该值**。
  //
  // 关键设计：q2「计时停在 60s」意味着**永远不需要显示走过的秒数** → 只需一个
  // 60s 单次定时器，到点渲染一次即可，作答期间 React 零每秒渲染（延续上一轮
  // 「避免跑秒造成性能」的裁定）。若将来要显示实时秒数，才需要引入每秒 tick。
  //
  // MUST 落盘「起点」而不是「已超时」布尔值：宿主会因 tool result 合并改 key、
  // 虚拟列表滚出滚回、页面刷新而反复重挂本卡（这是前三轮反复踩的坑）。只存布尔
  // 值的话，用户等 59 秒后随手滚一下卡片 → 定时器丢失 → 再等整整一分钟；
  // 存 `{step, at}` 就能在重挂后按剩余时间续算，且 step 对不上即视为已清零。
  const [slowAt, setSlowAt] = R.useState<number>(
    () => (saved && typeof saved.slowAt === "number" ? saved.slowAt : 0),
  );
  const [slowStep, setSlowStep] = R.useState<number>(
    () => (saved && typeof saved.slowStep === "number" ? saved.slowStep : -1),
  );
  const [slowFired, setSlowFired] = R.useState<boolean>(
    () => !!(saved && saved.slowFired === true),
  );
  const [answers, setAnswers] = R.useState<Record<string, QA>>(() => {
    const init: Record<string, QA> = {};
    questions.forEach((q, i) => {
      init[`q${i}`] = { type: qType(q), value: qType(q) === "multi" ? [] : "", other: "" };
    });
    // Overlay the saved selections (answers may carry `attachments` too).
    const sv = saved && saved.answers;
    if (sv && typeof sv === "object") {
      Object.keys(sv).forEach((k) => {
        if (init[k]) init[k] = { ...init[k], ...sv[k] };
      });
    }
    return init;
  });
  const [finalOther, setFinalOther] = R.useState(
    () => (saved && typeof saved.finalOther === "string" ? saved.finalOther : ""),
  );
  const [busy, setBusy] = R.useState(false);
  // Outcome line for the answered-card escape hatch ("释放阻塞").  Kept apart
  // from `localResult`, which holds the answer summary itself.
  //
  // MUST persist (持久化清单审计 2026-10-21): `showWait` is gated on
  // `!releasedNote`, so a card the user already force-released came back
  // claiming「已提交，模型思考中…」after any host remount — the same
  // family as the deadReason/ctrl+tab flip.  (`backendReleased` was already
  // being written but nothing read it back; the note text itself is what the
  // collapsed row and the wait gate actually look at.)
  const [releasedNote, setReleasedNote] = R.useState(
    () => (saved && typeof saved.releasedNote === "string" ? saved.releasedNote : ""),
  );
  const [localResult, setLocalResult] = R.useState(
    () => (saved && typeof saved.localResult === "string" ? saved.localResult : ""),
  );
  // True when the whole survey was skipped → render the collapsed summary
  // line instead of the full read-only card (user asked for this).
  // Seed from the tool output already present in the message: a card rendered
  // from history never hits the /result lookup (it starts out `answered`),
  // so reloads must recognise the skip from the text itself.  The backend's
  // whole-survey phrase is「跳过了本次问卷」, distinct from the per-question
  // 「（用户跳过本题）」that appears inside a normal submission.
  const [skippedAll, setSkippedAll] = R.useState(
    // 新版写实措辞（系统自动释放/系统自动跳过/问卷已跳过）不含「跳过了本次问卷」，
    // 只认旧正则会让新 payload 的卡完全不进折叠摘要（harness [AR1] 抓到）。
    () => !!((saved && saved.skippedAll))
          || /跳过了本次问卷|系统自动释放|系统自动跳过|问卷已跳过|用户手动释放阻塞/.test(outputText || ""),
  );
  // 跳过原因（用户裁定 2026-11-08 第 1 项）：卡片必须显示「为什么被跳过」，
  // 便于复盘自动模式整卷跳过。来源优先级 = 本卡落盘 > 工具输出文本 > /result。
  // MUST 落盘：宿主会因 tool result 合并改 key / 虚拟列表滚出滚回 / 刷新而
  // 反复重挂（与 deadReason/releasedNote 同族），丢了这个值卡片又只剩「跳过」。
  const [skipReason, setSkipReason] = R.useState(
    () => (saved && typeof saved.skipReason === "string" ? saved.skipReason : "")
          || parseSkipReason(outputText || ""),
  );
  // Attachments dropped into the final「其他意见」box (one upload per file).
  const [finalOtherAtt, setFinalOtherAtt] = R.useState<Attachment[]>(
    () => (saved && Array.isArray(saved.finalOtherAtt) ? saved.finalOtherAtt : []),
  );
  // Whether the collapsed summary is currently expanded by the user.
  const [expanded, setExpanded] = R.useState(
    () => !!(saved && saved.expanded),
  );
  // True once we go too long without a usable request_id → show self-rescue.
  const [stuck, setStuck] = R.useState(false);
  // When the current resolve attempt started, so the release entry can report
  // how long the panel has been unable to reach the backend.
  const firstTryAt = R.useRef(0);
  // Set when the backend tells us this survey is definitively over — either
  // the plugin was reloaded while it was open (orphan) or the record is gone
  // and was never answerable.  Without this the card retried forever and
  // submit/skip kept answering「问卷尚未就绪，请稍候」.
  // Restored from the persisted card state so a host remount cannot disguise an
  // already-dead survey as「✓ 已跳过问卷」(the ctrl+tab complaint).  See the
  // persist effect — deadReason is written there for exactly this reason.
  const [deadReason, setDeadReason] = R.useState(
    () => (saved && typeof saved.deadReason === "string" ? saved.deadReason : ""),
  );

  // ── Strict-gate rejection banner ──
  // When「提交」is refused because some visible question is unanswered, the
  // transient antd toast can be missed entirely (用户反馈「没看到任何提示」).
  // Mirror the same verdict into a PERSISTENT red line inside the card, and
  // stamp it with BUNDLE_TAG so it doubles as proof of which bundle is running:
  // if a stale pre-gate bundle is loaded, this line can never appear at all.
  // It is cleared by the next real interaction (an option click / skip /
  // submit that gets through).  Persisted so a host remount doesn't lose it.
  const [gateBlocked, setGateBlocked] = R.useState<string>(
    () => (saved && typeof saved.gateBlocked === "string" ? saved.gateBlocked : ""),
  );

  // ── Post-submit "model is thinking" hint ──
  // The card shows「✓ 已完成」the instant the answer is handed back, but the
  // agent still has to generate its next reply — a slow LLM call (429 rate
  // limit, long context) looks identical to「the survey is still blocking」.
  // Record WHEN the survey was settled so the answered card can honestly say
  // "已提交，模型思考中…（N 秒）", and auto-retire the hint so a historical
  // card never claims to be waiting.
  const [submittedAt, setSubmittedAt] = R.useState(
    () => (saved && typeof saved.submittedAt === "number" ? saved.submittedAt : 0),
  );

  // ── 等待行的生命周期标志（2026-10-22 四次裁定：改**后台计时**）──
  // 前台**不再读秒**：原 `waitSec`（每秒 setState）与 `resumeWaited`（冻结秒数）
  // 一并删除。前三轮都是为了"让秒数看起来对"而引入新缺陷（命令式写 DOM 被宿主
  // 重挂冲回 0s / 每秒重建整棵卡片 / 为抓事件把 MutationObserver 挂满 body 抢占
  // 主线程，反而拖慢已到达文字的绘制）。用户裁定 q0=「静」：等待期一句固定文案、
  // 不显示秒数；后台判到模型已输出时**只停自己的定时器、不改任何可见文字**。
  //   pastSoft     = 越过阻塞阈值 WAIT_SOFT_SEC → 文案升级为「释放阻塞」指引。
  //   waitRetired  = 到寿命上限 waitHintSec → 整行退休。注意它**不是**
  //                  「后台判定成功」的标志——判定成功只停轮询、不改视图，否则
  //                  就成了"提示闪一下就没了"（用户第二次裁定明确否决过）。
  // 两者都属「视图语义」标志，与 deadReason/releasedNote 同族，MUST persist：
  // 宿主会因 tool result 合并改 key、虚拟列表滚出滚回、页面刷新而反复重挂本卡，
  // 丢标志 = 已退休的行重亮 / 已升级的文案退回（持久化清单审计那条教训）。
  const [pastSoft, setPastSoft] = R.useState(
    () => !!(saved && saved.pastSoft === true),
  );
  const [waitRetired, setWaitRetired] = R.useState(
    () => !!(saved && saved.waitRetired === true),
  );

  // 本实例是否处于「可以后台观测这段等待」的状态：本实例真的提交过，**或**挂载了
  // 一张仍在寿命窗口内的近期卡（刷新/重挂载后继续观测同一段等待）。超出窗口 =
  // 历史卡：它的 elapsed 是卡片年龄而不是等待时长，既不显示等待行、也不挂释放
  // 按钮（用户裁定 q1=分情况）。useState 初值只跑一次，重挂载即重算。
  const observedWaitRef = R.useRef(
    !!(saved && typeof saved.submittedAt === "number"
       && saved.submittedAt > 0
       && Date.now() - saved.submittedAt < WAIT_HINT_DEFAULT_SEC * 1000),
  );
  // 后台计时是否已结束（判定到卡外文本增长，或到寿命上限）。用 **ref 而非 state**：
  // 停表完全不需要渲染，这正是"避免跑秒造成性能"的落点。重挂载后重跑一轮无害
  // ——判定幂等，且新基线会让它很快停下。
  const bgDoneRef = R.useRef(false);
  // 「越阈提示已发过一次」的守门：pastSoft 是 state，若把它放进轮询 effect 的
  // 依赖数组，setState → 依赖变化 → 整条链重启、文本基线重置，判定会被推晚一个
  // 轮询周期。用 ref 守就把这次渲染与计时链解耦（初值跟随已落盘的 pastSoft）。
  const pastSoftFiredRef = R.useRef(!!(saved && saved.pastSoft === true));

  // ── AI analysis state ──
  // Preferences persist per card; the analysis result is cached in state and
  // (server-side) in analysis_results.json so a reload can re-show it.
  // (prefs0 已移除：初值不再读 localStorage 镜像 —— 见下方 useState 注释)

  // ── Effective settings (schema-driven, server-merged) ──
  //
  // Card-local snapshot of `GET /effective-config`.  The card keeps its OWN
  // copy instead of reading a module global: two cards can belong to different
  // conversations, so a shared snapshot would let one card's chat leak into the
  // other's display.
  //
  // Deliberately starts from the built-in defaults and fills in after the
  // fetch resolves: a card must render correctly on the very first paint, even
  // offline.  Only the read-only display settings are consumed so far (batch 1
  // wiring covers the 作答 tab; behaviour flags follow in their own batch).
  const [effCfg, setEffCfg] = R.useState<Record<string, any>>(() => ({
    show_recommend_badge: true,
    slow_question_sec: 60,
  }));
  const effCfgRef = R.useRef<Record<string, any>>(effCfg);
  const setEff = (next: Record<string, any>) => {
    effCfgRef.current = next;
    setEffCfg(next);
  };
  /** Read one effective setting with a schema-default fallback. */
  const cfgOf = (key: string, fallback: any): any => {
    const v = effCfg[key];
    return v === undefined || v === null ? fallback : v;
  };
  // c5 是模块级开关（qTitle 在卡片外也被调用），每次渲染同步一次。
  _fallbackTitle = !!cfgOf("fallback_title", true);
  /** d4：等待提示阈值（秒）。读配置并非捕获——设置面板改完后，正在跑的
   *  等待链也要按新阈值判定，否则用户改了没反应。 */
  const waitHintSec = Math.max(30, Number(cfgOf("wait_hint_sec", WAIT_HINT_DEFAULT_SEC)) || WAIT_HINT_DEFAULT_SEC);
  // `mode` is PER-CARD (问题2): a card remembers its own AI/manual choice and a
  // switch here never leaks into the next survey.  The global prefs (model /
  // withContext / parallel) stay disk-backed (B3).  A fresh card seeds its mode
  // from the global default, then diverges on its own.
  // `mode` is SESSION-scoped (裁定 2026-11-04: 彻底会话级、废弃卡片级).
  //
  // It used to be seeded from this card's own saved state, which made the same
  // conversation behave differently per survey depending on which card the
  // user happened to toggle last.  Now it comes from the effective config
  // (会话覆盖 > 全局默认 > 内建), so one chat = one driving mode.
  //
  // `saved.mode` is deliberately IGNORED rather than migrated: the user chose
  // "直接忽略旧值，回落全局默认" over a one-off migration, and reading it here
  // would reintroduce the per-card divergence we just removed.
  // mode 是**会话级**配置，唯一权威是 `/effective-config`。
  //
  // 曾经写成 `normMode(cfgOf("mode", prefs0.mode))`：首帧 `effCfg` 只有内建
  // 默认值（不含 mode），于是回落到 `prefs0.mode` —— 也就是 localStorage 镜像
  // 里的旧值。用户报「已经配置了人工，实际却按只用推荐运行」就是这条链：
  // 全局默认是 recommend，镜像里存着 recommend，卡片便以 recommend 起跑并
  // 开始自动推进，等配置到达再 `setAnMode("manual")` 已经晚了。
  //
  // 现在首帧一律取内建默认 manual（不驱动、不会自动推进的保守值），真实模式
  // 只由 `/effective-config` 落地。代价是多等一次 round-trip 才开始（裁定 q2）。
  const initialMode: AnMode = "manual";
  const [anMode, setAnMode] = R.useState<AnMode>(initialMode);
  // 2026-11-26 子代理模式：问卷来源标识（'subagent' / ''），来自后端 survey-state。
  // 仅用于卡片头部渲染「来自子代理」徽标，不参与任何驱动/作答逻辑。
  const [cardSource, setCardSource] = R.useState<string>("");
  // 阶段 1（2026-11-07）：`isDriver` / `remoteSyncRef` / `shadowStateRef` 全部移除。
  // 三者都属于旧的前端权威方案：
  //   · isDriver     —— localStorage 租约选唯一驱动者（后端权威后不需要互斥）
  //   · remoteSyncRef—— 阻断 storage 事件乒乓（跨标签同步已删）
  //   · shadowStateRef —— 影子比对上报快照（已被 SSE 双向同步取代）
  // 初值一律为空占位，真实值只来自 `/effective-config`
  // （用户裁定 2026-11-04：卡片必须与设置页显示同一个值，禁止自己兜底）。
  // 旧实现读 `prefs0`（localStorage 镜像），会在配置到达前先显示一个可能过期的值。
  const [anModel, setAnModel] = R.useState<string>("");
  // 服务端标记「这个 model_id 是跟随当前对话模型得来的，不是用户显式配置的」。
  // 纯展示用：让用户看得出这个模型是哪来的，不参与任何判断逻辑。
  const [followActive, setFollowActive] = R.useState<boolean>(false);
  const [anCtx, setAnCtx] = R.useState<boolean>(false);
  const [anParallel, setAnParallel] = R.useState<boolean>(false);
  const [providers, setProviders] = R.useState<any[]>([]);
  const [anBusy, setAnBusy] = R.useState(false);
  const [anResult, setAnResult] = R.useState<any>(null);
  const [anError, setAnError] = R.useState("");
  const [anOpen, setAnOpen] = R.useState(false);
  // ── US-013: 「查看分析」气泡外部点击关闭 ──
  // 面板挂 qm-actions 行容器直下（不再走 antd Popover 自带关闭），手法同
  // US-002/012：独立 mousedown 监听，点触发器（anPopRef）或面板（anPanelRef）
  // 内部不关闭，点外部收起。互斥组不涉及本气泡（与原 Popover 行为一致）。
  const anPopRef = R.useRef<any>(null);
  const anPanelRef = R.useRef<any>(null);
  // ── US-017: 修复「点了查看分析，弹窗瞬间消失」（真宿主必现）──
  // 旧实现靠 document 上的 mousedown 判定「点外部」。问题在于打开弹窗与
  // 关闭判定共用同一次用户事件：触发器的 mousedown 先于它自己的 click，
  // 而 effect 在渲染提交后才注册监听；真宿主里紧接着到达的 mousedown
  // （点按序列中的后续事件 / 同一按键的合成事件）会立刻把刚打开的弹窗关掉
  // ——用户看到的就是「点了按钮，遮罩闪一下没了」。
  // 修法：① 记下打开时刻，OPEN_GUARD_MS 内的 mousedown 一律不关（吞掉
  //        打开那一次点按序列的余波）；② 遮罩自身、以及卡内任何点击都
  //        不关闭（遮罩单独挂 onClick 关闭，取代「文档级点外部」判定），
  //        判定不再依赖 ref 在 portal 重渲染后是否仍然有效。
  const anOpenedAt = R.useRef<number>(0);
  R.useEffect(() => {
    if (anOpen) anOpenedAt.current = Date.now();
  }, [anOpen]);
  R.useEffect(() => {
    if (!anOpen) return undefined;
    const onDocDown = (ev: any) => {
      // 打开弹窗的那一次点按序列余波：不关闭。
      if (Date.now() - anOpenedAt.current < 350) return;
      const t = ev && ev.target;
      if (anPopRef.current && t && anPopRef.current.contains(t)) return;
      if (anPanelRef.current && t && anPanelRef.current.contains(t)) return;
      setAnOpen(false);
    };
    const onKeyDown = (ev: any) => {
      if (ev && ev.key === "Escape") setAnOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anOpen]);
  // ── US-001: 卡片 header 弹出层基础设施 ──
  // 「更多」(⋮) 菜单与「查看上下文」(ⓘ) 气泡的受控开关。本 story 只搭
  // 基础设施：菜单项为占位（点击仅收起，不接任何现有逻辑），气泡为占位
  // 文案；后续 story 在此基础上接通模板选择 / 跳过 / 释放阻塞等入口。
  const [moreOpen, setMoreOpen] = R.useState(false);
  const [ctxOpen, setCtxOpen] = R.useState(false);
  // 弹出层根容器：点击外部区域（容器之外）时统一收起两个弹出层。
  const hdrPopRef = R.useRef<any>(null);
  // US-012: 上下文气泡/模板选择面板上移到 qm-actions 行容器后，不再被
  // hdrPopRef（headerPopups 触发器容器）包含——各加独立面板 ref 一并判定，
  // 保证「点击面板内部不触发关闭」。更多菜单/跳过确认仍由 hdrPopRef 覆盖。
  const hdrCtxPanelRef = R.useRef<any>(null);
  const hdrTplPanelRef = R.useRef<any>(null);
  R.useEffect(() => {
    if (!moreOpen && !ctxOpen) return undefined;
    const onDocDown = (ev: any) => {
      const t = ev && ev.target;
      if (hdrPopRef.current && t && hdrPopRef.current.contains(t)) return;
      if (hdrCtxPanelRef.current && t && hdrCtxPanelRef.current.contains(t)) return;
      setMoreOpen(false);
      setCtxOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreOpen, ctxOpen]);
  // ── US-002: 运行选择（模式）下拉胶囊 ──
  // ModeSwitch 与 ModelCapsule 同为 hook-free（以普通函数调用），弹出开合
  // 状态由卡片持有；modePopRef 供「点击外部关闭」判定（手法同 US-001，
  // 独立监听、不触碰已验证的 headerPopups 逻辑）。
  const [modeOpen, setModeOpen] = R.useState(false);
  const modePopRef = R.useRef<any>(null);
  // US-012: 模式下拉面板移出触发器容器（挂 qm-actions 行容器）后单独锚定；
  // 点击面板内部不得触发关闭，故 popRef（触发器）与 panelRef（面板）合并判定。
  const modePanelRef = R.useRef<any>(null);
  R.useEffect(() => {
    if (!modeOpen) return undefined;
    const onDocDown = (ev: any) => {
      const t = ev && ev.target;
      if (modePopRef.current && t && modePopRef.current.contains(t)) return;
      if (modePanelRef.current && t && modePanelRef.current.contains(t)) return;
      setModeOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeOpen]);
  // Popover open/state for the capsule picker lives here (its component is
  // hook-free by design — see ModelCapsule).
  const [capOpen, setCapOpen] = R.useState(false);
  const [capTab, setCapTab] = R.useState<"paid" | "free">("paid");
  // Per-question analysis (REQ-004): results are cached by question index so
  // stepping between questions is a pure read, and `analysedRef` records which
  // questions have already been analysed (REQ-008: analyse the question on
  // screen, once).
  const qResultsRef = R.useRef<Record<number, any>>({});
  const analysedRef = R.useRef<Record<number, boolean>>({});
  // Mirrors `visStep` for use inside async callbacks (avoids stale closures
  // without re-creating the callbacks on every question change).
  const visStepRef = R.useRef(0);
  // Holds the AbortController of the in-flight analysis fetch (null when idle),
  // so「终止分析」can release the pending request.
  const anAbortRef = R.useRef<any>(null);
  // Bumped whenever the user changes something that must invalidate a previous
  // auto-analysis (model switch), so the effect below re-runs even though its
  // other dependencies are unchanged.
  const [anNonce, setAnNonce] = R.useState(0);

  // ── Prompt templates (REQ-001/002/003) ──
  // The LIBRARY is global (one shared store on the server); only the SELECTION
  // is per-card: `templateId` persists in this card's state and a fresh card
  // falls back to the library default, so one card's choice never leaks into
  // the next survey (same discipline as `mode`).
  const [templates, setTemplates] = R.useState<any[]>([]);
  // 只来自 `/effective-config` 的 template_id（服务端已把「未配置」解析成库默认）。
  const [tplId, setTplId] = R.useState<string>("");
  const tplIdRef = R.useRef(tplId);
  tplIdRef.current = tplId;
  // US-003: template-picker panel open state — hoisted into the parent card.
  // 原 TemplateCapsule 胶囊已从 header 移除，tplOpen 现在驱动「更多」菜单里
  // 「选择模板」展开的模板选择弹层（渲染在 headerPopups 容器内）。
  const [tplOpen, setTplOpen] = R.useState(false);
  const [tplMgrOpen, setTplMgrOpen] = R.useState(false);
  const [tplEdit, setTplEdit] = R.useState<any>(null);   // {id,name,system,user} | null
  // US-003: 模板选择弹层（挂在 headerPopups 容器内）的外部点击关闭。
  // 独立监听（手法同 US-002 的 modePopRef），不触碰 US-001 已验证的
  // more/ctx 关闭逻辑；容器内点击（含弹层自身）不关闭。
  R.useEffect(() => {
    if (!tplOpen) return undefined;
    const onDocDown = (ev: any) => {
      // US-012: 模板选择面板挂 qm-actions 行容器，独立 ref 一并判定。
      const t = ev && ev.target;
      if (hdrPopRef.current && t && hdrPopRef.current.contains(t)) return;
      if (hdrTplPanelRef.current && t && hdrTplPanelRef.current.contains(t)) return;
      setTplOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tplOpen]);
  // ── US-004: 「跳过问卷」二次确认气泡 ──
  // 跳过整卷是不可逆动作（PRD 需求 F：提交区防误触）。菜单里点「跳过问卷」
  // 不再直接 skipAll，先弹确认气泡；确认后才走原 skipAll 逻辑。
  // 状态提升到卡片体（hook-free 手法同 US-001~003）；弹层渲染在
  // headerPopups 容器内，外部点击关闭独立监听（手法同 tplOpen 的
  // useEffect，不触碰已验证的 more/ctx 关闭逻辑）。
  const [skipConfirmOpen, setSkipConfirmOpen] = R.useState(false);
  R.useEffect(() => {
    if (!skipConfirmOpen) return undefined;
    const onDocDown = (ev: any) => {
      const el = hdrPopRef.current;
      if (el && ev && ev.target && el.contains(ev.target)) return;
      setSkipConfirmOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skipConfirmOpen]);

  // ── US-010: 释放阻塞  二次确认 ──
  // boss 反馈： 点击直接执行了，缺二次确认。现在  点击只打开确认气泡，
  // 确认后才执行 rescue/releaseBlocked（原函数零改动，仅包一层触发入口）。
  // releaseConfirmFn 存「待执行的释放函数」；四处 （答题中/准备中/折叠行/
  // 已答只读）共用同一气泡与 state。互斥：打开本气泡时收起全部 header 弹层
  // （见 releaseLockBtn 的 onClick）；反向互斥在各弹层入口 onClick 里
  // setReleaseConfirmOpen(false)。
  const [releaseConfirmOpen, setReleaseConfirmOpen] = R.useState(false);
  const releaseConfirmFn = R.useRef<(() => void) | null>(null);
  const releaseConfirmRef = R.useRef<any>(null);
  R.useEffect(() => {
    if (!releaseConfirmOpen) return undefined;
    const onDocDown = (ev: any) => {
      const el = releaseConfirmRef.current;
      if (el && ev && ev.target && el.contains(ev.target)) return;
      // 点  触发按钮本身不算「外部」：mousedown 先于 click，若不豁免，
      // 会出现「mousedown 关闭 + click 再打开」的假切换（永远关不上）。
      const t = ev && ev.target;
      if (t && t.closest && t.closest("[data-qm-release-lock]")) return;
      setReleaseConfirmOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [releaseConfirmOpen]);

  // ── AI autopilot (无人值守自动答题) ──
  // When AI mode is on and NOT paused, each analysed question is auto-filled
  // with the model's recommendation and the card advances to the next question,
  // ending in an auto-submit.  `autoPaused` is the takeover latch (#4): the
  // user can stop it without changing the model preference.  It persists with
  // the card so a remount (virtual-scroll / reload) does not silently resume a
  // run the user had stopped.
  const [autoPaused, setAutoPaused] = R.useState<boolean>(
    () => !!(saved && saved.autoPaused),
  );
  const autoPausedRef = R.useRef(autoPaused);
  autoPausedRef.current = autoPaused;
  // Guards against double-submitting the last question once the driver reaches
  // the 其他意见 page.
  const autoSubmitRef = R.useRef(false);
  /** 自动提交失败重试次数（裁定 q1：上限 3 次，用尽交给用户手动提交）。
   *  这是对「一次性锁存」的修正：旧实现置位后永不复位，只要第一次提交失败
   *  （限流/瞬时 500）整张卡就永久停在末页，用户看到的就是「卡在最后一题」。 */
  const autoSubmitTriesRef = R.useRef(0);
  /** 1B（2026-11-05）：哪些题是「因为没有推荐」被自动跳过的（真实题号）。
   *  只用于显示与摘要；数据侧的权威记录是 answers[..].skipped_by。
   *  用 ref + version 而不是 state 数组：驱动是 effect 里连跑的，
   *  setState 不会立刻反映到本轮循环，而这里需要在同轮内多次写入。 */
  const noRecRef = R.useRef<Record<number, boolean>>({});
  const [noRecVersion, setNoRecVersion] = R.useState(0);
  // Question keys THIS instance has written at least once (manual click, skip,
  // analysis-apply, driver fill).  Untouched keys are empty *because this
  // instance never saw the interaction* — a host remount created a fresh
  // instance while the user's clicks live on the outgoing one.  Persist and
  // submit both reconcile those keys against localStorage instead of clobbering
  // the sibling's recorded answer with our pristine initializer.
  const touchedRef = R.useRef<Set<string>>(new Set());
  const markTouched = (k: string) => { if (k) touchedRef.current.add(k); };
  // Records which questions the autopilot has already auto-advanced past, so a
  // re-render never double-fills or double-steps the same question.
  const appliedRef = R.useRef<Record<number, boolean>>({});
  // Bumped whenever a per-question result lands in `qResultsRef` so the
  // autopilot effect (which reads that ref, not state) re-runs deterministically.
  const [qVersion, setQVersion] = R.useState(0);
  // Marks a question whose analysis has SETTLED — successfully, with a failed
  // recommendation, or by explicit cancel.  The autopilot waits on this (not
  // on a result object) so a failed question auto-skips instead of stalling
  // the whole survey.
  const doneRef = R.useRef<Record<number, boolean>>({});

  // `backendDown`：SSE 是否断开（后端推送不可用）。
  //
  // ★ 声明位置必须**早于所有用到它的 effect**，否则触发 TDZ
  //   （`Cannot access 'backendDown' before initialization`）—— 组件体里
  //   `const` 也是按顺序求值的，hooks 闭包同样如此。
  //
  // 三处消费者：
  //   ① 自动分析 effect（:3796，阶段 4 新增守卫）—— 后端在线就不重复分析
  //   ② 驱动推进 effect（:4778，阶段 2 起）—— 后端在线就不重复推进
  //   ③ 双向同步 effect —— backendDown 只作降级提示，**不作上报闸门**
  //      （阶段 1 教训：SSE 是接收通道，POST 是发送通道，两者必须解绑）
  const [backendDown, setBackendDown] = R.useState(false);
  const backendDownRef = R.useRef(false);
  backendDownRef.current = backendDown;


  // ── Prefs: explicit writes only ──
  // The old code persisted on every change **including the one that fires at
  // mount**, keyed by tool_call_id.  Both halves of that were wrong: a fresh
  // card stamped its defaults over the stored choice, and the per-card key
  // meant nothing could be found anyway — the reported「模型每次被重置」.
  // Now a card only writes when the user actually touches a control.
  const prefsTouched = R.useRef(false);

  // Set once the hydrate effect below has settled (disk value applied, or the
  // backend was unreachable and the local mirror stands).  The AI auto-analysis
  // waits for it: firing on a stale mirror could run the survey in the wrong
  // mode and burn a model call that the 429 limiter is likely to eat.  Kept as
  // a ref and paired with an `anNonce` bump so the gate costs no extra render
  // round-trip.
  // ── FIX-2: 把「重读生效配置」抽成一个可重复调用的函数 ─────────────
  //
  // hydrate 只在挂载时跑一次；另一个标签页改了模式后本页不会知道，于是两边
  // 各按各的模式驱动。这个函数让本页在收到跨标签信号时能跟上。
  // 只覆盖 mode / model / ctx / parallel（与 hydrate 的语义一致），
  // 不动模板选择（卡片级，REQ-002）。
  // 暂停到期自动切回的定时器（2026-11-30 需求 3）。每次 refresh 按最近的
  // 暂停到期时间重设；到期后重拉配置，此时暂停已失效 → 切回时间策略模式。
  const pauseTimerRef = R.useRef<any>(null);

  const refreshEffective = async (): Promise<void> => {
    try {
      const eff = await fetchEffectiveConfig(
        "", true, cardSessionId(callId), currentAgentId(),
      );
      if (!eff || !eff.config) return;
      const c: any = eff.config;
      setEff(c);
      if (c.mode !== undefined) setAnMode(normMode(c.mode));
      if (typeof c.model_id === "string" && c.model_id) setAnModel(c.model_id);
      if (typeof c.with_context === "boolean") setAnCtx(c.with_context);
      if (typeof c.parallel === "boolean") setAnParallel(c.parallel);
      // 模式变了 → 让分析/驱动重新评估当前题（否则新模式下不会重新起跑）。
      setAnNonce((n: number) => n + 1);
      // ── 暂停到期自动切回（需求 3）──
      // 清掉旧定时器，按 pauses 里最近的到期时间设一个；到期重拉配置。
      // 到点时该暂停已失效、pauses 不再含它 → 不会重设，链条自然终止。
      if (pauseTimerRef.current) {
        clearTimeout(pauseTimerRef.current);
        pauseTimerRef.current = null;
      }
      const pauses = eff.pauses || {};
      const pending = Object.keys(pauses)
        .map((k) => Number(pauses[k] && (pauses[k] as any).until) || 0)
        .filter((u) => u > Date.now());
      if (pending.length) {
        const nextUntil = Math.min.apply(null, pending);
        pauseTimerRef.current = setTimeout(
          () => { void refreshEffective(); },
          Math.max(1000, nextUntil - Date.now() + 300),
        );
      }
    } catch (_) { /* 读不到就保持现状，卡片绝不因配置不可达而报错 */ }
  };

  const prefsReadyRef = R.useRef(false);

  const applyPrefs = (patch: Partial<AnalysisPrefs>) => {
    // ── mode is SESSION-scoped (裁定 2026-11-04) ──
    //
    // Two separate effects on one click, both intended:
    //   ① this card switches immediately — the user expects the mode they just
    //      clicked to drive THIS survey, not to wait for a round-trip;
    //   ② the choice persists as a per-session override, so the NEXT survey in
    //      this chat starts from it.
    //
    // It is NOT written to the card state any more: that store was the old
    // per-card source of truth, and keeping it would let a stale card value
    // beat the session setting on the next mount.
    if (patch.mode !== undefined) {
      setAnMode(patch.mode);
      void pushSessionOverride(
        { mode: patch.mode }, cardSessionId(callId), currentAgentId(),
      );
      // FIX-2：通知其它标签页「模式变了」。storage 事件只在**别的**标签页
      // 触发，所以本页不会收到自己的通知，无回声风险。
      try { localStorage.setItem(SESSION_PREFS_KEY, MY_TAB + ":" + Date.now()); }
      catch (_) { /* quota — 忽略 */ }
    }
    // ── 其余四项也一律写「当前会话」，不再写全局（2026-11-04 裁定乙）──
    //
    // 用户原话：「当前在卡片上修改，等于直接修改当前会话中的设置，2者并不冲突」。
    // 旧实现把 model/ctx/parallel 写到**全局** `POST /prefs`（磁盘
    // analysis_prefs.json），于是「在卡片上改一次模型」会悄悄改掉所有会话的
    // 默认值 —— 与会话级设置面板显示的值也会不一致。
    //
    // 现在四项都进会话覆盖（后端 SETTINGS_SCHEMA 里它们的 scope 都是 both，
    // 实测可写入）；全局默认只能从「全局默认」页改，两条路互不干扰。
    const sessPatch: Record<string, any> = {};
    if (patch.modelId !== undefined) sessPatch.model_id = patch.modelId;
    if (patch.withContext !== undefined) sessPatch.with_context = patch.withContext;
    if (patch.parallel !== undefined) sessPatch.parallel = patch.parallel;
    if (!Object.keys(sessPatch).length) return;

    // 先改本卡的即时状态（用户点了就该立刻看到生效），再落会话覆盖。
    if (patch.modelId !== undefined) setAnModel(patch.modelId);
    if (patch.withContext !== undefined) setAnCtx(patch.withContext);
    if (patch.parallel !== undefined) setAnParallel(patch.parallel);

    // 不再写 localStorage 镜像（用户裁定 2026-11-04 追问 q2：直接删除，
    // 以后只认服务端配置）。镜像曾是两处显示分叉的来源之一：卡片读它、
    // 设置页从不读它，一旦它比服务端旧，两处就必然不同。

    void pushSessionOverride(sessPatch, cardSessionId(callId), currentAgentId());
  };

  // ── Prompt-template handlers (REQ-001/002/003) ──
  /** Select the template for THIS card.  Card-scoped: never global (REQ-002).
   *  A new template invalidates cached recommendations, like a model change. */
  const selectTemplate = (id: string) => {
    if (!id || id === tplId) return;
    setTplId(id);
    tplIdRef.current = id;
    // 会话级（裁定 2026-11-04 q1）：改模板等于改本会话设置，下一份问卷照样用它。
    // 仍保留卡片态一份，让本卡在宿主重挂载后不丢选择。
    mergeCardState(callId, { templateId: id });
    void pushSessionOverride(
      { template_id: id }, cardSessionId(callId), currentAgentId(),
    );
    setAnResult(null);
    qResultsRef.current = {};
    analysedRef.current = {};
    setAnNonce((n: number) => n + 1);
  };

  /** Create/update a template in the GLOBAL library (REQ-003/005).  The
   *  backend enforces the JSON contract (REQ-006); its message is shown as-is. */
  const onSaveTemplate = async (tpl: any) => {
    const res: any = await saveTemplate({
      id: tpl.id || "", name: tpl.name || "",
      system: tpl.system || "", user: tpl.user || "",
    });
    if (!res.ok) { toast("error", res.error || "保存失败"); return; }
    setTemplates(res.items || []);
    setTplEdit(null);
    toast("success", "模板已保存");
  };

  /** Delete a custom template (built-ins are refused by the backend). */
  const onDeleteTemplate = async (id: string) => {
    const res: any = await deleteTemplate(id);
    if (!res.ok) { toast("warning", res.error || "删除失败"); return; }
    setTemplates(res.items || []);
    // If the deleted template was in use here, fall back to a safe default.
    const ids = (res.items || []).map((t: any) => t.id);
    if (ids.indexOf(tplIdRef.current) === -1) {
      const fallback = ids[0] || "";
      setTplId(fallback);
      tplIdRef.current = fallback;
      mergeCardState(callId, { templateId: fallback });
    }
    toast("success", "模板已删除");
  };

  // ── 阶段 1（2026-11-07）：删除驱动租约 + 跨标签页 localStorage 同步 ──
  //
  // 旧方案（FIX-2）三层：origin 防乒乓、localStorage 租约选唯一驱动者、只读横幅。
  // 用户裁定它是治标：租约只是让两个错误的前端"选一个来跑"，需要 TTL/续租/
  // 崩溃接管恰恰证明状态放错了地方。现在由后端单一 state + SSE 广播承担，
  // 这三层全部失效并被移除（见上方「与后端权威 state 双向同步」effect）。
  //
  // 保留的一小段：其它标签页改了**会话偏好**时重读生效配置。偏好不属于
  // 问卷推进状态，仍走 localStorage 通知（成本最低、无需后端参与）。
  R.useEffect(() => {
    if (answered) return undefined;
    const onStorage = (ev: any) => {
      try {
        if (String(ev && ev.key || "") === SESSION_PREFS_KEY) {
          void refreshEffective();
        }
      } catch (_) { /* ignore */ }
    };
    window.addEventListener("storage", onStorage);
    // 同页的时间策略暂停/恢复（2026-11-30 需求 2）：storage 事件本页收不到，
    // 设置面板与卡片通常同页，故用 CustomEvent 让卡片即时切模式。
    const onPauseChange = () => { void refreshEffective(); };
    window.addEventListener(SCHEDULE_PAUSE_EVENT, onPauseChange);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(SCHEDULE_PAUSE_EVENT, onPauseChange);
      // 卸载时清掉暂停到期定时器，避免对已卸载组件 setState。
      if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, callId]);


  // Hydrate once per card: model list + the prefs stored on disk.  Disk wins
  // over this browser's mirror (the choice may have been made elsewhere), and
  // when nothing was ever picked the capsule follows **this conversation's own
  // model** (B2).  That derived default is deliberately NOT persisted, so the
  // capsule keeps tracking the conversation until an explicit choice is made.
  R.useEffect(() => {
    // #7 perf: a card rendered from HISTORY (answered) shows only its read-only
    // view — it never renders the model capsule / template pill / analysis
    // bubble, so hydrating providers / prefs / templates / active-model would
    // fire 4-5 useless requests *per historical card* on every page refresh.
    // A long chat with many old surveys turned that into a mount-time request
    // storm (the reported「长对话刷新是否假死」concern).  Skip entirely.
    if (answered) return;
    let alive = true;
    sweepLegacyPrefs();
    (async () => {
      const [list, remote, tplRes, effRes] = await Promise.all([
        fetchProviders(), fetchRemotePrefs(), fetchTemplates(),
        // Chat identity: the card knows its own session; the server resolves
        // it to a chat UUID (the host never exposes one to the front end).
        fetchEffectiveConfig(
          "", true, cardSessionId(callId), currentAgentId(),
        ),
      ]);
      if (!alive) return;
      setProviders(list);
      // Prompt templates (REQ-001/005): the library is global; this card only
      // remembers WHICH one it selected.  An unset/vanished selection falls
      // back to the library default so a stale id never breaks a run.
      setTemplates(tplRes.items);
      // Effective settings for THIS chat.  Failure keeps the built-in
      // defaults already in state — a card must never block on settings.
      //
      // The RESOLVED mode is applied right here, not further down: `mode` is
      // session-scoped, and the global prefs fetched below carry their own
      // `mode` (the GLOBAL default).  Applying that one would silently undo a
      // session override — exactly the bug [AC6] pinned: the same chat's next
      // card started in `ai` although the chat had been switched to `manual`.
      if (effRes && effRes.config) {
        const c = effRes.config;
        setEff(c);
        // EVERY session-scoped key resolves here, from the merged config
        // (会话覆盖 > 全局默认 > 内建) — never from the global prefs record
        // below, which only knows the global default.  Reading a key from
        // `remote` would silently undo a session override (the [AC6] bug).
        if (c.mode !== undefined) setAnMode(normMode(c.mode));
        if (typeof c.model_id === "string" && c.model_id) setAnModel(c.model_id);
        if (typeof c.with_context === "boolean") setAnCtx(c.with_context);
        if (typeof c.parallel === "boolean") setAnParallel(c.parallel);
        // Template selection is card-scoped by design (REQ-002), but the
        // library default may come from the session override.
        if (typeof c.template_id === "string" && c.template_id) {
          setTplId(c.template_id); tplIdRef.current = c.template_id;
        }
        // 注意：这里刻意只在**配置提供了值**时才覆盖，不写成「否则回落库默认」。
        // 用户在本卡里刚选过模板（卡片态里有值）时，库默认会把它盖回去。
      }
      const ids = tplRes.items.map((t: any) => t.id);
      if (!tplIdRef.current || ids.indexOf(tplIdRef.current) === -1) {
        const fallback = tplRes.defaultId || ids[0] || "";
        if (fallback) { setTplId(fallback); tplIdRef.current = fallback; }
      }
      //  这里刻意【没有任何兜底】。
      //
      // 用户裁定（2026-11-04）：卡片与设置页必须显示同一个值，因此两边都只认
      // `/effective-config` 的返回值。曾经存在的三条额外路径——localStorage
      // 镜像 `prefs0`、全局 prefs `remote`、以及「model_id 为空就去问
      // `/models/active`」——正是两处显示不一致的全部来源（实测：卡片显示
      // `sensenova:deepseek-flash`，设置页 `model_id` 为空）。
      //
      // 「跟随当前对话模型」没有消失，它的解析搬到了服务端
      // （`_fill_follow_active`），返回 `__follow_active__` 供 UI 标注。
      // 后端不可达时卡片就是空值：这是「只认服务端配置」的既定代价（裁定 q2）。
      if (effRes && effRes.config) {
        const c2 = effRes.config as any;
        setFollowActive(c2.__follow_active__ === true);
      }
      prefsReadyRef.current = true;
      // 页面刷新/卡片挂载时若策略正处暂停期，按到期时间设定时器（需求 3）：
      // 到期自动重拉配置，切回时间策略模式。用 hydrate 已拿到的 effRes，
      // 不额外发请求；refreshEffective 内会清掉旧定时器再重设。
      if (effRes && (effRes as any).pauses) {
        const pauses = (effRes as any).pauses as Record<string, { until: number }>;
        const pending = Object.keys(pauses)
          .map((k) => Number(pauses[k] && pauses[k].until) || 0)
          .filter((u) => u > Date.now());
        if (pending.length && pauseTimerRef.current) {
          clearTimeout(pauseTimerRef.current);
          pauseTimerRef.current = null;
        }
        if (pending.length) {
          const nextUntil = Math.min.apply(null, pending);
          pauseTimerRef.current = setTimeout(
            () => { void refreshEffective(); },
            Math.max(1000, nextUntil - Date.now() + 300),
          );
        }
      }
      // The gate flipped after the analysis effect already ran (and skipped),
      // so nudge it — reuses anNonce, which the effect already depends on.
      setAnNonce((n: number) => n + 1);
    })();
    return () => { alive = false; };
    // Intentionally runs once per card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId]);

  // Restore a previously computed analysis (e.g. after a page reload).
  // The question-scoped lookup happens in the `visStep` effect below, which
  // already fetches the result belonging to the question on screen — a
  // card-level restore here would show another question's recommendation.
  // Keep `visStepRef` in step with the visible question so async analysis
  // callbacks can tell whether their question is still the one on screen.
  R.useEffect(() => { visStepRef.current = visStep; }, [visStep]);

  /** US-004: push the capsule's model choice to THIS survey as a temporary
   *  override, so the backend autopilot (mode=ai) drives the remaining
   *  un-analysed questions with it instead of the run-params snapshot taken at
   *  creation.  Card-scoped and ephemeral: writes SurveyState.model_override
   *  only — never analysis_prefs.json, never another survey, and the next
   *  survey still starts from the run-params model.
   *
   *  Returns true when the override is in effect on the backend.  On failure it
   *  surfaces a visible toast and returns false so the caller can keep the
   *  current question's bubble (the backend will still analyse with the OLD
   *  model, so wiping the bubble would fork UI from what actually runs). */
  const syncModelOverride = async (modelId: string): Promise<boolean> => {
    try {
      const resp = await fetch(apiUrl("/question-modal/survey-model-override"), {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ tool_call_id: callId, model_id: modelId }),
      });
      const d = await resp.json().catch(() => ({}));
      if (!resp.ok || !d || d.ok === false) {
        toast("warning", "临时模型未同步，自动分析仍用原模型");
        return false;
      }
      return true;
    } catch (_) {
      toast("warning", "临时模型未同步，自动分析仍用原模型");
      return false;
    }
  };

  /** Ask the backend to analyse **the question currently on screen** with the
   *  chosen capsule model.
   *
   *  Analysis is per question (REQ-004): the request carries `question_index`
   *  plus the answers given so far, so the backend can ground the
   *  recommendation in this survey's earlier answers (REQ-005) and the result
   *  is stored per question, where a rerun simply overwrites it (REQ-007). */
  const runAnalysis = async (mode: "auto" | "manual") => {
    if (anBusy) return;
    const qi = visStep;                    // the question being analysed
    setAnBusy(true);
    setAnError("");
    // One controller per run: aborting the fetch stops *us* waiting, while the
    // matching POST /analyze/cancel stops the model calls server-side (a fetch
    // abort alone cannot reach a request already handing in the backend).
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    anAbortRef.current = ctrl;
    try {
      const resp = await fetch(apiUrl("/question-modal/analyze"), {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          request_id: reqId,
          tool_call_id: callId,
          session_id: cardSessionId(callId),
          title,
          questions,
          model_id: anModel,
          mode,
          with_context: anCtx,
          parallel: anParallel,
          question_index: qi,
          answers,
          template_id: tplIdRef.current,
          // b5：单题分析超时来自生效配置（后端会钳到 [30,600]）
          timeout_sec: Number(cfgOf("model_timeout_sec", 120)) || 120,
        }),
        signal: ctrl ? ctrl.signal : undefined,
      });
      const d = await resp.json().catch(() => ({}));
      // The backend puts the reason in `analysis.error` (with a generic
      // `ok:false` at the top level) — reading the top level only used to fall
      // through to "分析失败 HTTP 200", which told the user nothing.  Surface the
      // real reason, and keep the status only as a last resort.
      const analysis = (d && d.analysis) || null;
      const reason = (analysis && analysis.error) || (d && d.error) || "";
      if ((d && d.cancelled) || (analysis && analysis.cancelled)) {
        // User stopped it on purpose — say so plainly, never as a failure.
        setAnError("已终止分析。");
      } else if (!resp.ok || !d || d.ok === false || (analysis && analysis.ok === false)) {
        setAnError(reason || ("分析失败（服务返回 " + resp.status + "）"));
      } else if (analysis) {
        // Cache per question, and only surface it when that question is still
        // the one on screen (the user may have moved on while it ran).
        qResultsRef.current[qi] = analysis;
        analysedRef.current[qi] = true;
        if (visStepRef.current === qi) setAnResult(analysis);
        // #2: a one-shot toast replaces the permanent header chip, so the
        // header row never shifts width when an analysis finishes.
        toast("success", "第 " + (qi + 1) + " 题 AI 分析完成");
      }
    } catch (e: any) {
      // An intentional abort surfaces as an AbortError; report it as such.
      const aborted = anAbortRef.current === ctrl && ctrl && ctrl.signal.aborted;
      if (aborted || (e && e.name === "AbortError")) {
        setAnError("已终止分析。");
      } else {
        setAnError("分析请求失败：" + (e && e.message ? e.message : e));
      }
    } finally {
      if (anAbortRef.current === ctrl) anAbortRef.current = null;
      setAnBusy(false);
      // The question has now settled (result / empty / failure / cancel).  Tell
      // the autopilot so it can advance — a failed question auto-skips rather
      // than stalling the survey — and wake the driver effect.
      doneRef.current[qi] = true;
      setQVersion((v: number) => v + 1);
    }
  };

  /** Rerun the question on screen, reusing the stored preferences (REQ-003). */
  const rerunAnalysis = () => {
    const qi = visStep;
    // Drop the previous result so the bubble shows the fresh run, not stale
    // text; the backend overwrites the stored record as well (REQ-007).
    delete qResultsRef.current[qi];
    setAnResult(null);
    setAnError("");
    void runAnalysis("manual");
  };

  /** Cancel the in-flight analysis WITHOUT touching the visible error slot.
   *
   *  Used by the skip paths (#3): stepping past a question or abandoning the
   *  survey must also abort the model call that is still running for it —
   *  otherwise the backend keeps the slot busy and the NEXT question can never
   *  reach the LLM, and for a whole-survey skip the parked request keeps the
   *  chat locked (409 on every later message).  `qi` defaults to the question
   *  currently on screen, read synchronously before the caller advances. */
  const stopAnalysis = (qi?: number) => {
    const idx = qi !== undefined ? qi : visStepRef.current;
    // Fire-and-forget the server-side cancel first so the model call itself is
    // interrupted, not just our wait on it.
    try {
      void fetch(apiUrl("/question-modal/analyze/cancel"), {
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({
          tool_call_id: callId, request_id: reqId, question_index: idx,
        }),
      }).catch(() => { /* abort below is the user-visible part */ });
    } catch (_) { /* ignore */ }
    // ★ 同时通知**后端 runner** 停掉它自己那次分析（`cancel_analysis`）。
    //
    // 上面那个 `/analyze/cancel` 只作用于同名 task 表 —— 而阶段 3 起 ai 分析
    // 由后端 runner 在 `await analyze_survey(...)` 里跑，它的 task key 不同，
    // 前端中止请求根本触达不到。用户实测的后果：点了「停止分析」，后端仍在
    // 烧配额，且 runner 继续 park 在那次调用上；随后切「只用推荐」时
    // `_sync_runners` 因「旧 task 未完成」而起不来的旧行为会让问卷彻底不动。
    //
    // 后端收到后会 stop_runner（取消在飞分析）并**按当前 mode 重新同步**：
    // ai → 重新分析当前题；recommend → 立刻按推荐推进；manual → 静默。
    try {
      void postSurveyActionAsync(callId, "cancel_analysis", {});
    } catch (_) { /* 上报失败不阻断本地中止 */ }
    try { anAbortRef.current?.abort(); } catch (_) { /* ignore */ }
    setAnBusy(false);
  };

  /** Stop a running analysis and tell the user (the explicit 「终止分析」 button). */
  const cancelAnalysis = () => {
    stopAnalysis();
    setAnError("已终止分析。");
  };

  /** Take over from the autopilot (#4).  Pausing halts the fill→advance loop
   *  and stops any analysis in flight; resuming clears the per-question guards
   *  so the survey drives itself again from the question on screen. */
  const toggleAutoPause = () => {
    if (!autoPaused) {
      stopAnalysis();            // halt the current model call too
      setAutoPaused(true);
      toast("info", "已暂停自动答题，你可以手动作答");
    } else {
      appliedRef.current = {};
      doneRef.current = {};
      analysedRef.current = {};
      autoSubmitRef.current = false;
      setAutoPaused(false);
      setAnNonce((n: number) => n + 1);   // re-trigger analysis of this question
      toast("info", "已恢复自动答题");
    }
  };

  // Show the result belonging to the question on screen.  Switching is a pure
  // cache lookup — it must never fire a model call by itself (REQ-002), and a
  // question analysed earlier keeps its own result instead of re-running.
  R.useEffect(() => {
    // #7 perf: answered (history) cards never show the analysis bubble, so the
    // per-question /analysis lookup is a useless request for them — and on a
    // refreshed long chat it multiplies across every historical survey.
    if (answered) return;
    const cached = qResultsRef.current[visStep];
    setAnResult(cached || null);
    const q = "?tool_call_id=" + encodeURIComponent(callId)
      + "&question_index=" + visStep;
    let alive = true;
    fetch(apiUrl("/question-modal/analysis") + q, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d || !d.found || !d.analysis) return;
        qResultsRef.current[visStep] = d.analysis;
        if (visStepRef.current === visStep) setAnResult(d.analysis);
      })
      .catch(() => { /* ignore */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId, visStep]);

  // AI automation analyses **the question on screen**, and does so as the user
  // moves between questions (REQ-008) — never a whole-survey sweep.  Each
  // question is analysed at most once per card, so stepping back to an
  // already-analysed question is a pure read (REQ-002).
  R.useEffect(() => {
    if (answered) return;
    if (!prefsReadyRef.current) return;    // wait for the authoritative mode
    if (anMode !== "ai") return;
    // ★ 阶段 4（2026-11-07）：后端在线时**让位**，不要重复分析。
    //
    // 这里的守卫此前是缺失的 —— 而下面「驱动推进」effect（:4761）从阶段 2
    // 起就有对称的守卫。两者不对称的后果实测确证（verify_phase4_audit.py）：
    //
    //   后端 `_runner_loop` 对每道 ai 题调一次 `analyze_survey`（结果用于
    //   填答案）；前端这个 effect 又对同一题 `POST /analyze` 一次（结果只
    //   用于渲染气泡）。**同一题烧两份配额**，而用户当天已被 429 限流数百次，
    //   这正是「抢不到配额 → 看门狗 60s 释放」的同类故障。
    //
    // 让位后气泡怎么填？后端把每题结果写进 `per_question` 并广播，前端通过
    // 已有的 `/analysis` 回查路径（`qResultsRef` restore）拿到，语义不变。
    //
    // 降级：SSE 断开 → `backendDown=true` → 前端恢复自分析，与改动前一致。
    // 这是必须保留的降级路径：SSE 一挂就完全不分析的话，用户会看到空气泡。
    if (!backendDown) return;
    if (!argsReady(args) || !questions.length) return;
    if (analysedRef.current[visStep]) return;
    if (busy) return;                       // a run is already in flight
    analysedRef.current[visStep] = true;
    void runAnalysis("auto");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, anMode, callId, anNonce, anCtx, anParallel, questions, visStep,
      // backendDown 必须在内：它由 SSE 连接状态驱动，变化时要重新评估
      // 「让位还是自己分析」。漏了就永远停在让位状态（连不上也不分析）。
      backendDown]);

  /** Apply the model's recommendation for the CURRENT question, so the user
   *  can accept it and continue (the analysis is per question, REQ-004). */
  const applyAnalysis = () => {
    const per = (anResult && anResult.per_question) || [];
    if (!per.length) return;
    // 加固①：「套用推荐」只有在**真的取到 choice** 时才算成功。若本题分析
    // 失败/被截断（choice 为空，卡片只剩标题），此前会照常弹「已套用成功」
    // 却什么都没填——空操作假成功。这里改为如实告知，绝不谎报。
    const usable = per.some((p: any) => {
      if (p.type === "multi") {
        return String(p.choice || "").split(/[、,，]/).map((s) => s.trim()).filter(Boolean).length > 0;
      }
      return String(p.choice || "").trim().length > 0;
    });
    if (!usable) {
      toast("warning", "本题未得到有效推荐（分析可能失败或被截断），请点「重新分析」或更换模型");
      return;
    }
    setAnswers((prev) => {
      const next: Record<string, QA> = { ...prev };
      per.forEach((p: any) => {
        const key = `q${p.index}`;
        markTouched(key);
        const cur = next[key] || { type: p.type, value: "", other: "" };
        if (p.type === "multi") {
          const chosen = String(p.choice || "")
            .split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
          next[key] = { ...cur, value: chosen };
        } else {
          next[key] = { ...cur, value: p.choice || cur.value };
        }
      });
      return next;
    });
    toast("success", "已套用 AI 推荐（可继续手工调整后提交）");
  };

  /** Close the card out: the survey can no longer be answered.
   *
   *  `released` records whether the *backend* block was already lifted.  It
   *  is informational only — every caller must go through `convergeAfterRelease`
   *  (or an explicit backend ack) so a card can never close while the agent is
   *  still parked, which is what left chats answering
   *  「A task is already running」forever. */
  const converge = (reason: string, notice: string, released = false) => {
    // Closing the card must also stop any analysis the AI is still running,
    // or the parked model request keeps the chat locked (#3).
    stopAnalysis();
    setDeadReason(reason);
    setSkippedAll(true);
    setLocalResult(notice);
    setStuck(false);
    setAnswered(true);
    forgetReqId(callId);
    // Deliberately KEEP the card-state blob (answered/skippedAll/localResult):
    // it makes the convergence stick across remounts and page reloads, so a
    // stranded card shows the notice instead of probing again.
    if (released) mergeCardState(callId, { backendReleased: true });
  };

  /** Lift the backend block, then close the card.  The card is only closed
   *  once the backend confirms it (or confirms the record is gone); a network
   *  failure leaves the card probing, because the survey may still be alive
   *  behind a temporary outage.  Returns true when the card was closed. */
  const convergeAfterRelease = async (
    reason: string, notice: string,
  ): Promise<boolean> => {
    const rel = await releaseBackend(callId, cardSessionId(callId));
    if (!rel.ok) {
      // Could not lift the block — keep the card (and the release lock) so
      // the user can retry, instead of pretending the survey is over.
      setStuck(true);
      setUploading(false);
      return false;
    }
    converge(reason, notice, rel.released);
    return true;
  };

  // ── Persist the whole interaction state on every change ──
  //
  // The card lives in a virtualised list and is unmounted whenever it scrolls
  // out of view; the host also remounts it when a message is re-keyed (it
  // merges a tool call and its output into ONE list item, so the React key
  // changes the moment the output arrives — chat-vendor `mergeToolMessages`).
  // Every field that drives the UI is therefore mirrored to localStorage,
  // keyed by the tool call id.
  //
  // Written IMMEDIATELY (no debounce).  This used to be a 400ms trailing
  // debounce, which left a window in which a remount silently discarded a
  // selection the user had just made — the reported 「点击选项后被取消」.
  // A click's state update commits in the same tick, so persisting here is
  // durable well before any host-driven remount (which needs a fresh SSE
  // event) can occur.
  R.useEffect(() => {
    // 阶段 1：`remoteSyncRef` 已随 localStorage 跨标签同步一起移除。
    // 现在「别处写入」走 SSE → adopt() → 它会重建 localStorage，
    // 而本 effect 回写的是同一份数据（值相同），不会再形成乒乓。
    // Reconcile against the durable copy BEFORE writing it back: keys this
    // instance never touched must keep whatever a sibling instance recorded.
    // Without this, a remounted (pristine) instance would immediately overwrite
    // the user's persisted click with its empty initializer — destroying the
    // very evidence the submit-time reconcile needs.
    const stored = loadCardState(callId)?.answers;
    mergeCardState(callId, {
      // reqId included: submit/skip are dead without it, and it must
      // survive the remount that a focus-regain (e.g. closing the file
      // dialog) triggers.
      reqId,
      visStep,
      answers: reconcileWithPersisted(answers, stored, touchedRef.current),
      finalOther, finalOtherAtt,
      answered, skippedAll, expanded, localResult, submittedAt, skipReason,
      // pastSoft / waitRetired MUST persist (同 deadReason/releasedNote 家族)：
      // 宿主会因 tool result 合并改 key、虚拟列表滚出滚回、页面刷新而反复重挂
      // 本卡；丢标志 = 已退休的行重亮，或已升级的文案退回成普通等待。
      pastSoft, waitRetired,
      // 题级用时（五次裁定）：slowAt 存**计时起点**而非布尔值——重挂载后按
      // 剩余时间续算，否则用户等 59s 后滚一下卡片就要再等一分钟。slowStep 把
      // 起点绑定到题号，重挂后若题号对不上即自动清零重计。
      slowAt, slowStep, slowFired,
      // deadReason MUST persist alongside skippedAll: converge() sets both, but
      // the collapsed row renders「问卷已失效」only while deadReason is set.
      // Without it, a remount (switching windows with ctrl+tab makes the host
      // re-key this list item) restored skippedAll but lost the reason, so a
      // dead survey disguised itself as「✓ 已跳过问卷」— exactly the reported
      // 「切窗口把整卷跳过」.  Restoring it keeps the truth across remounts.
      deadReason,
      gateBlocked,
      releasedNote,
      autoPaused, templateId: tplId,
    });
  }, [callId, reqId, visStep, answers, finalOther, finalOtherAtt,
      answered, skippedAll, expanded, localResult, submittedAt, skipReason,
      pastSoft, waitRetired, slowAt, slowStep, slowFired,
      deadReason, autoPaused, tplId,
      gateBlocked, releasedNote]);

  // ── 等待行的后台生命周期（2026-10-22 四次裁定：去掉前台读秒）──
  // 一条 effect、一个低频定时器（BG_POLL_MS）、**零 MutationObserver**。
  // 每轮只做三件事，全部排在浏览器空闲时段（whenIdle）跑：
  //   1. 到寿命上限 → 整行退休（必要渲染之一）；
  //   2. 越过阻塞阈值 → 文案升级为释放指引（必要渲染之二，只做一次）；
  //   3. 「卡外文本」比基线净增长 ≥ RESUME_MIN_GROWTH → 判到 agent 已继续输出，
  //      **只停轮询、不改视图**（用户裁定 q0=静）。于是既不可能谎报「等待 0s」，
  //      也不会"闪一下就消失"让用户以为没有反馈。
  // 成本：等待期内 React 渲染次数 ≤ 2；旧版每秒重建整棵卡片（≈10 节点/秒跑满
  // 180s），且 MutationObserver 在流式输出期高频做全量 DOM 扫描抢占主线程——
  // 用户说的「提交后模型等几秒才输出」正是被这个抢占拖住渲染（后端放行时刻
  // 有 kind=answered 记录为证，与前端无关）。现在两条都归零。
  R.useEffect(() => {
    if (!answered || !submittedAt || waitRetired) return undefined;
    // 只服务「本实例真的提交过 / 或挂载仍在寿命窗口内的近期卡」；历史卡零计时。
    if (!observedWaitRef.current) return undefined;
    let id = 0;
    let dead = false;
    // 基线**同步**采集，不等第一次轮询：越晚采集，提交后立刻恢复的那段输出就被
    // 算进基线而"看不见"，于是 20s 后被误报成「已越过阻塞阈值，多为限流」。
    // 这一刻卡片刚切到只读态，宿主顶多有个「生成中」占位气泡（textContent="-"），
    // 已被 _meaningfulLen 净化，不会污染基线。-1 = 定位不到本卡，轮询里会重试。
    let base = externalTextLen(callId);

    const round = () => {
      if (dead) return;
      const waited = Math.floor((Date.now() - submittedAt) / 1000);
      // 1) 寿命上限：整行退休，后台计时随之结束。
      if (waited >= waitHintSec) {
        bgDoneRef.current = true;
        setWaitRetired(true);
        return;
      }
      // 2) 后台判定：卡片之外是否已出现可读的模型输出。**必须先于**下面的越阈
      //    升级——否则同一轮里"明明已判到模型在输出"却紧接着显示"已越过阻塞
      //    阈值，多为模型限流/报错"，那就是彻头彻尾的假警报。
      if (!bgDoneRef.current) {
        const ext = externalTextLen(callId);
        if (ext >= 0) {
          if (base < 0) base = ext;
          else if (ext - base >= RESUME_MIN_GROWTH) bgDoneRef.current = true;
        }
      }
      // 3) 越过阻塞阈值：**仅在没判到输出时**才升级文案。用 ref 守（pastSoft 不
      //    进依赖数组），否则 setState → 依赖变化 → 整条轮询链重启、基线被重置，
      //    判定被推晚一个轮询周期。
      if (!bgDoneRef.current && waited >= WAIT_SOFT_SEC && !pastSoftFiredRef.current) {
        pastSoftFiredRef.current = true;
        setPastSoft(true);
      }
      if (bgDoneRef.current) {
        // 判到了 → **彻底停止轮询**（用户要求"判到前台已有输出则停止计时"）。
        // 剩下唯一一次排程是到上限把这一行退休，期间零回调、零 DOM 访问。
        id = setTimeout(() => { if (!dead) setWaitRetired(true); },
                        Math.max(1000, (waitHintSec - waited) * 1000));
        return;
      }
      id = setTimeout(() => { if (!dead) whenIdle(round); }, BG_POLL_MS);
    };

    whenIdle(round);
    return () => { dead = true; clearTimeout(id); };
  }, [answered, submittedAt, waitRetired]);


  // ── Attachment plumbing ──
  //
  // The file input itself lives at module scope (see getFileInput): opening
  // the OS dialog blurs the window, and re-focusing it makes the host remount
  // this card, so a card-owned <input> would be detached before its `change`
  // ever fired.  Here we only SUBSCRIBE to the module-level delivery channel.
  const [uploading, setUploading] = R.useState(false);
  const [attError, setAttError] = R.useState("");

  // Apply attachments to whichever question is on screen at delivery time.
  const applyAtts = (atts: Attachment[], target: string, key: string) => {
    if (!atts.length) return;
    if (target === "final") {
      setFinalOtherAtt((prev) => prev.concat(atts));
    } else {
      setAnswers((prev) => {
        const k = key || `q${visStep}`;
        markTouched(k);
        const cur = prev[k] || { type: "text", value: "", other: "" };
        return { ...prev, [k]: { ...cur, attachments: (cur.attachments || []).concat(atts) } };
      });
    }
  };

  R.useEffect(() => {
    if (!callId) return;
    const onAtts = (atts: Attachment[], target: string, key: string, failed?: string[]) => {
      applyAtts(atts, target, key);
      if (failed && failed.length) setAttError(failed.join("；"));
      else setAttError("");
    };
    const onBusy = (b: boolean) => setUploading(b);
    _attListeners.set(callId, onAtts);
    _busyListeners.set(callId, onBusy);
    // Pick up anything that finished while this card was unmounted.
    const stashed = takeStashedAttachments(callId);
    if (stashed.length) {
      stashed.forEach((s) => applyAtts([s.att], s.target, s.key));
    }
    setUploading(_uploadBusy > 0);
    return () => {
      if (_attListeners.get(callId) === onAtts) _attListeners.delete(callId);
      if (_busyListeners.get(callId) === onBusy) _busyListeners.delete(callId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId, visStep]);

  const openPicker = (target: "q" | "final", key: string) =>
    requestFilePick(callId, target, key);

  /** Paste a file anywhere in the「其他」box / text answer, like the composer. */
  const onPasteFiles = (e: any, target: "q" | "final", key: string) => {
    const files = pasteFiles(e);
    if (!files.length) return;                 // plain text → let it through
    try { e.preventDefault(); } catch (_) { /* ignore */ }
    // Paste has no OS dialog and no remount in between; go straight to upload.
    void deliverPickedFiles(files, callId, target, key);
  };

  // ── Folded history card → recover the real answer from the backend ──
  //
  // The host replaces old tool results with a pointer stub once the session
  // grows, so a card rendered from history has no inline answer to show.
  // Look it up by tool_call_id; if the backend no longer remembers it (the
  // result cache lives in memory and dies with a restart), degrade to a
  // neutral notice — never render the English stub as if it were the answer.
  R.useEffect(() => {
    if (!folded || recovered) return;
    let alive = true;
    fetchStoredResult(callId).then((r) => {
      if (!alive || !r) return;
      if (r.kind === "skipped" && !r.answers) setSkippedAll(true);
      // 后端 /result 现在带 skip_reason / skipped_by；折叠历史卡也要能显示原因。
      const rr = String(r.skip_reason || "").trim();
      if (rr) setSkipReason((prev) => prev || rr);
      setRecovered(formatStoredResult(questions, r));
    });
    return () => { alive = false; };
  }, [folded, callId, recovered]);
  // `useEffect` above intentionally depends only on these primitives; adding
  // `questions` would re-run on every render (new array identity).

  // ── ★ 历史卡救援：挂载即问后端「这张卡是否已经答过」(2026-11-09) ──
  //
  // 用户报障：历史卡片明明已正常结束，却渲染成**可点上下题的答题态**，
  // 部分还提示「问卷已失效」。
  //
  // 根因是 `answered` 的三条判据同时失效：
  //   ① `saved`（localStorage 卡片态）会被 `sweepStoredStates()` 清掉 ——
  //      **超 7 天删除**、**超 80 条按最旧淘汰** → 老卡片拿不到；
  //   ② 长会话里宿主会把旧 tool result **整个裁剪**（不是折叠成 stub）→
  //      `outputText=""` 且 `folded=false`；
  //   ③ ⇒ `answered=false` → 按「新问卷」渲染 → 答题按钮回来了。
  // 接着它以「未答」身份去轮询 `/survey-state`，而该表是**内存表**（及可被
  // prune 清理的落盘），查不到 → 12 次 + 45s 后 `die("gone")` → 「已失效」。
  //
  // `/result` 是**磁盘持久化**的已答记录（`answered_results.json`，按
  // tool_call_id 存），不受内存清理影响 —— 这是唯一可靠的真相源。
  // 所以挂载时直接问它：有记录就立刻切只读，不再走探测/收敛那条路。
  //
  // 注意门控 `!answered`：已是只读的卡不重复请求（历史卡零请求原则）。
  R.useEffect(() => {
    if (answered || !callId) return;
    // 有内联 output 的卡不需要救援：那本来就是宿主给的真实结果。
    if (outputText) return;
    let alive = true;
    fetchStoredResult(callId).then((r) => {
      if (!alive || !r) return;
      if (r.kind === "skipped" && !r.answers) setSkippedAll(true);
      const rr = String(r.skip_reason || "").trim();
      if (rr) setSkipReason((prev) => prev || rr);
      // 答案文本既用于只读渲染，也是「这张卡真的答过」的证据。
      setRecovered((prev) => prev || formatStoredResult(questions, r));
      setLocalResult(formatStoredResult(questions, r));
      setAnswered(true);
      forgetReqId(callId);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId, answered, outputText]);

  // Resolve THIS card's pending record (matched by tool_call_id, so stale
  // cards in the same history can never resolve someone else's question),
  // and detect an answer given before a page reload.
  //
  // Order: restore a remembered request_id and *validate* it → fall back to
  // a fresh lookup by tool_call_id → keep whatever we learn in localStorage.
  R.useEffect(() => {
    if (answered) return;
    let alive = true;
    let tries = 0;
    // 连续网络失败计数（成功一次即清零）。用于把「无限 5 秒心跳」改成
    // 用户裁定的方案C：先转分钟级低频探活，超时再彻底停。见 NET_* 常量。
    let netFails = 0;
    let firstNetFailAt = 0;
    let netStopped = false;
    let wakeBound = false;
    let timer: any = 0;
    let stuckTimer: any = 0;
    if (!firstTryAt.current) firstTryAt.current = Date.now();

    // Did this card ever hold a usable id?  A record that *was* pending and
    // is now gone is definitively over — no need to keep probing.  A record
    // we have never seen may simply be racing the backend's create(), so
    // that case gets a grace period instead of instant convergence.
    let everHadId = !!recallReqId(callId);
    // `/result` 救援只做一次（见 retryLater）：避免轮询变成两个端点的双倍流量。
    let rescueTried = false;

    const succeed = (p: any) => {
      if (!alive || !p || !p.request_id) return;
      everHadId = true;
      // 成功即清零：正常的创建竞态不该被计入"持续失败"，否则会误降频。
      netFails = 0;
      firstNetFailAt = 0;
      netStopped = false;
      setReqId(p.request_id);
      setStuck(false);
      // Stop probing — we have a usable id now.
      //
      // NOTE: the rescue countdown is deliberately NOT cancelled here.  It
      // used to be, which meant the「释放本次问卷」button only ever appeared
      // when the card could not reach the backend at all — a *healthy* card
      // blocking the chat had no escape hatch, and that is exactly what the
      // user reported ("等待并没有出现释放按钮").  The countdown is about the
      // chat being parked, not about connectivity, so it keeps running.
      if (timer) { clearTimeout(timer); timer = 0; }
      rememberReqId(callId, p.request_id,
                    p.session_id || currentSessionId(), p.agent_id);
    };

    /** The backend says this survey can never be answered again.
     *
     *  "Gone"/"orphan" describes the *record*; it does NOT prove the agent
     *  stopped waiting.  The card must therefore lift the backend block before
     *  it disappears, otherwise the chat stays locked with「A task is already
     *  running」— the exact field failure this guards against. */
    const die = (reason: string) => {
      if (!alive) return;
      if (timer) { clearTimeout(timer); timer = 0; }
      if (stuckTimer) { clearTimeout(stuckTimer); stuckTimer = 0; }
      void convergeAfterRelease(reason,
        reason === "orphan"
          ? "本次问卷已失效：问卷服务在作答期间重启，原来的等待已中断。\n"
            + "无需再操作，请直接在对话中继续。"
          : "本次问卷已失效：后端已不再保留这条记录（可能已过期或服务曾重启）。\n"
            + "无需再操作，请直接在对话中继续。");
    };

    // ① A stored id is only trusted after the backend confirms it is still
    //    pending and still belongs to this very tool call.
    const stored = recallReqId(callId);
    const verifyStored = async () => {
      if (!stored) return false;
      const chk = await checkPendingById(stored.request_id);
      if (!alive) return true;               // torn down; stop quietly
      if (chk.kind === "found") {
        const d = chk.data;
        // Option 3: reject an id that now points at someone else's call.
        if (d.tool_call_id && callId && d.tool_call_id !== callId) {
          forgetReqId(callId);
          return false;
        }
        succeed(d);
        return true;
      }
      if (chk.kind === "orphan") { die("orphan"); return true; }
      if (chk.kind === "absent") forgetReqId(callId);  // stale → re-resolve
      return false;                                     // error → try source
    };

    // Keep probing — with no timeout by design, a dead panel would strand
    // the whole chat, so we must revive ourselves when the backend returns:
    // fast for the first few tries, then a slow 5s heartbeat forever.
    //
    // `absentOnly` marks the one case that can end in convergence: the
    // backend ANSWERED and said it has no such record.  A network failure
    // must never be mistaken for that — the survey may be perfectly alive
    // behind a temporary outage, so that path retries indefinitely.
    const retryLater = (absentOnly = false) => {
      if (!alive) return;
      tries += 1;
      // absentOnly=true 代表**后端答了话**（明确说没有这条记录），属确定性结果，
      // 不能算网络失败 —— 否则会把本该收敛的路径误降频。
      if (!absentOnly) {
        netFails += 1;
        if (!firstNetFailAt) firstNetFailAt = Date.now();
      }
      if (absentOnly) {
        // ★ 判「失效」之前必须先问 `/result`（2026-11-09）。
        //
        // `absentOnly` 只说明 **`/survey-state` 这张内存表**里没有该记录，
        // ≠「问卷没答过」。真实故障：已答记录在 `/result`（磁盘持久化）
        // 里好好的，但 state 表被清理过（prune / 插件重启 / 我这轮就清掉了
        // 110 条），于是旧逻辑直接 `die("gone")`，用户看到「问卷已失效」——
        // 而答案其实一直可查。
        //
        // 所以：先查 `/result`，有记录就**立刻切只读**（这才是如实状态）；
        // 确实没有才继续走原来的收敛判定。用 `rescueTried` 保证只查一次，
        // 不把轮询变成两个端点的双倍流量。
        if (!rescueTried) {
          rescueTried = true;
          fetchStoredResult(callId).then((r) => {
            if (!alive) return;
            if (r) {
              if (r.kind === "skipped" && !r.answers) setSkippedAll(true);
              const rr = String(r.skip_reason || "").trim();
              if (rr) setSkipReason((prev) => prev || rr);
              setRecovered(formatStoredResult(questions, r));
              setLocalResult(formatStoredResult(questions, r));
              setAnswered(true);
              forgetReqId(callId);
              return;                     // 已确定答过 → 不再判 gone
            }
            retryLater(true);             // 确认没答过 → 走原判定
          });
          return;
        }
        // Definitive-miss escape hatch.  Without it a lost record meant the
        // card probed forever while「提交」/「跳过」answered「尚未就绪」.
        if (everHadId) { die("gone"); return; }
        const elapsed = Date.now() - (firstTryAt.current || Date.now());
        if (tries >= 12 && elapsed >= GONE_AFTER_MS) { die("gone"); return; }
      }
      // ── 退避决策（2026-11-13 反代拦截修复）──────────────────────
      //
      // 旧实现：`tries < 8 ? 700 : 5000` —— 前 8 次 700ms，之后**永远 5 秒**。
      // 后者在域名被 WAF 拦截时会持续制造请求，进而触发更严格的封禁。
      //
      // 新实现按「连续网络失败」而不是「总尝试次数」分档（成功会自动清零，
      // 所以正常的"问卷还没建好"竞态仍走快速重试，手感不变）：
      //   前 N 次失败   → 700ms 快速重试（正常竞态）
      //   达阈值        → 60s 低频探活（保留自愈，请求量降到 1/60）
      //   持续超 15 分钟 → 彻底停止（不再产生任何请求）
      if (netFails >= NET_FAIL_BEFORE_SLOW) {
        const failingFor = Date.now() - (firstNetFailAt || Date.now());
        if (failingFor >= NET_GIVEUP_AFTER_MS) {
          // 停止探测。卡片保留现状与「释放本次问卷」出口，不再打后端。
          // 用户切回标签页 / 手动点「释放」仍可恢复（见下面的 focus 唤醒）。
          netStopped = true;
          // 彻底停也要留一条**用户可触发**的恢复通道：切回标签页即重新探一次。
          // 用户裁定方案C 的"彻底停"是"不再自动产生请求"，不是"永久瘫痪"。
          if (!wakeBound) {
            wakeBound = true;
            try {
              if (typeof document !== "undefined" && document.addEventListener) {
                document.addEventListener("visibilitychange", () => {
                  try {
                    if (document.visibilityState !== "visible") return;
                    if (!alive || !netStopped) return;
                    // 用户回来了 → 清零计数、重新快速探测一轮。
                    netStopped = false;
                    netFails = 0;
                    firstNetFailAt = 0;
                    tries = 0;
                    tick();
                  } catch (_) { /* ignore */ }
                });
              }
            } catch (_) { /* 无 DOM 环境（harness）→ 仅保留低频探活语义 */ }
          }
          return;
        }
        timer = setTimeout(tick, NET_SLOW_PROBE_MS);
        return;
      }
      timer = setTimeout(tick, tries < NET_MAX_FAST_TRIES ? NET_FAST_RETRY_MS : 5000);
    };

    // ② Fresh lookup by tool_call_id (+ session), then the "already answered
    //    in a previous page load" probe.
    const fromSource = () => {
      resolvePending(callId, cardSessionId(callId)).then((res) => {
        if (!alive) return;
        if (res.kind === "found") { succeed(res.data); return; }
        if (res.kind === "orphan") { die("orphan"); return; }
        if (res.kind === "error") { retryLater(false); return; }  // unreachable
        // absent → we may simply have had nothing to ask with (no call id and
        // no host-provided session).  Try the sole-pending fallback before
        // concluding anything.
        resolveSolePending(cardSessionId(callId)).then((sole) => {
          if (!alive) return;
          if (sole) {
            // Refuse a survey that belongs to a *different* tool call: that is
            // another card's question, and answering it here would hijack it.
            if (sole.tool_call_id && callId && sole.tool_call_id !== callId) {
              fetchStoredResult(callId).then((r) => {
                if (!alive) return;
                if (r) { setAnswered(true); forgetReqId(callId); return; }
                retryLater(true);
              });
              return;
            }
            succeed(sole);
            return;
          }
          // absent → maybe already answered in a previous page load.
          fetchStoredResult(callId).then((r) => {
            if (!alive) return;
            if (r) {
              if (r.kind === "skipped" && !r.answers) setSkippedAll(true);
              const rr = String(r.skip_reason || "").trim();
              if (rr) setSkipReason((prev) => prev || rr);
              setAnswered(true);
              forgetReqId(callId);
              return;
            }
            retryLater(true);
          });
        });
      });
    };

    const tick = () => {
      if (!alive) return;
      if (!stored) { fromSource(); return; }
      verifyStored().then((handled) => {
        if (!alive || handled) return;
        fromSource();
      });
    };

    // Countdown to the escape hatch.  Measured from the moment the card
    // appears, not from a failure: while a survey is blocking, the chat
    // answers every new message with 409「A task is already running」, so the
    // user must always be able to release it — even when the card itself is
    // perfectly healthy.  `succeed()` intentionally leaves this running.
    stuckTimer = setTimeout(() => { if (alive) setStuck(true); }, STUCK_AFTER_MS);

    tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      if (stuckTimer) clearTimeout(stuckTimer);
    };
  }, [answered, callId]);

  // Self-rescue: the survey is blocking the whole chat, and this card cannot
  // reach the backend for its request_id.  Release the block so the host
  // stops answering 409「A task is already running for this chat」and the
  // user can keep talking.  Skips THIS tool call only — other pending
  // surveys in the same session are untouched.
  const rescue = async () => {
    setBusy(true);
    try {
      // Explicit user action → two stages.  First the plugin's own endpoints
      // (/skip by request_id, then the session-wide /cancel-session).  If they
      // cannot actually release anything, escalate to the host's run stop,
      // because only that can unpark an agent whose Future lives in an older
      // service.  That escalation is deliberately kept OUT of
      // `releaseBackend` so the automatic convergence paths can never cancel a
      // healthy run.
      //
      // Note the cross-instance shape: localStorage still holds the old
      // request_id, so /skip runs and answers 404 (the new service never had
      // that record) → reason "gone"/"none" with released=false.  Those are
      // exactly the cases that must escalate.
      const sid = cardSessionId(callId);
      let rel = await releaseBackend(callId, sid);
      // Escalate whenever the plugin could not *prove* it unparked anything.
      //
      // "orphan" is the treacherous one: the record was found on disk but has
      // no live Future in the answering service — the classic shape after a
      // hot reload, where the parked Future belongs to the *older* module
      // generation.  It reads as released:true, yet the agent is still parked,
      // so it must escalate too.
      //
      // A network failure is deliberately NOT escalated: the survey may be
      // perfectly alive behind a transient outage, and cancelling the run
      // would be strictly worse than telling the user to retry.
      const unproven = !rel.released || rel.reason === "orphan";
      if (unproven && rel.reason !== "network" && sid) {
        const hs = await hostStopFallback(sid);
        if (hs.ok && hs.released) rel = hs;
        else if (hs.ok && !rel.ok) rel = { ok: true, released: false, reason: "gone" };
      }
      if (!rel.ok) {
        throw new Error(
          rel.reason === "network"
            ? "网络不可达，未能释放；请稍后重试"
            : "未能取得问卷句柄（" + rel.reason + "）");
      }
      if (rel.released) {
        // The agent is unparked; close the card out.  A user-initiated
        // release is a *skip*, not a failure — only a dead record earns the
        //「已失效」styling.  The host-stop path is different: it cancels the
        // run outright, so the agent will NOT resume — say so plainly instead
        // of promising「会话可继续」.
        const viaHost = rel.reason === "host-stop";
        converge(rel.reason === "orphan" ? "orphan" : "",
          rel.reason === "orphan"
            ? "本次问卷已失效：问卷服务在作答期间重启，原来的等待已中断。\n"
              + "无需再操作，请直接在对话中继续。"
            : viaHost
              ? "本次问卷已释放：已直接终止本次运行，会话可继续对话。\n"
                + "（插件端记录已不可达，例如插件刚重载过；本次回答未回传给模型。）"
              : "用户跳过了本次问卷。",
          true);
        toast("info",
          viaHost ? "已释放本次问卷（已终止本次运行）" : "已释放本次问卷，会话可继续");
      } else {
        // Nothing was pending any more — the block is already gone.
        converge("gone",
          "本次问卷已失效：后端已不再保留这条记录（可能已过期或服务曾重启）。\n"
          + "无需再操作，请直接在对话中继续。",
          true);
        toast("info", "本次问卷已失效，已关闭");
      }
    } catch (e: any) {
      toast("error", "释放失败: " + (e && e.message ? e.message : e));
    } finally { setBusy(false); }
  };

  // Escape hatch for a card that already shows its answer/skip summary but
  // whose chat is *still* locked (409).  Same two-stage backend release as
  // `rescue`, deliberately WITHOUT calling `converge`: an answered card must
  // keep showing the user's submission, so the outcome goes to a side note.
  const releaseBlocked = async () => {
    setBusy(true);
    try {
      const sid = cardSessionId(callId);
      let rel = await releaseBackend(callId, sid);
      const unproven = !rel.released || rel.reason === "orphan";
      if (unproven && rel.reason !== "network" && sid) {
        const hs = await hostStopFallback(sid);
        if (hs.ok && hs.released) rel = hs;
        else if (hs.ok && !rel.ok) rel = { ok: true, released: false, reason: "gone" };
      }
      if (!rel.ok) {
        setReleasedNote(rel.reason === "network"
          ? "网络不可达，未能释放；请稍后重试。"
          : "未能取得问卷句柄（" + rel.reason + "）。");
        toast("error", "释放失败：网络或句柄不可达");
        return;
      }
      if (rel.released) {
        const viaHost = rel.reason === "host-stop";
        setReleasedNote(viaHost
          ? "已直接终止本次运行，会话可继续对话。（插件端记录已不可达，本次回答未回传给模型。）"
          : "已释放本次问卷的阻塞，会话可继续。");
        toast("info", viaHost ? "已释放阻塞（已终止本次运行）" : "已释放阻塞，会话可继续");
      } else {
        setReleasedNote("后端已无这条记录的阻塞：会话当前不应被本次问卷锁住。"
          + "若发新消息仍报 A task is already running，请点宿主输入框的「停止」。");
        toast("info", "后端已无此阻塞，无需释放");
      }
    } catch (e: any) {
      toast("error", "释放失败: " + (e && e.message ? e.message : e));
    } finally { setBusy(false); }
  };

  // ── US-005: 释放阻塞  icon 微按钮（demo v5 形态）──
  // 形态迁移：各渲染路径底部/卡内的「释放阻塞/释放本次问卷」按钮统一收口到
  // header 右上角的一个  icon（与 US-001 的 icon 微按钮同规格：24px、
  // 边框、圆角、warn 警示色）。出现条件沿用各路径现有判定（showRelease /
  // stuck / slowActive）——本 helper 只承载触发入口，不新增/不改变任何释放
  // 判定；点击行为由调用方传入：答题中主卡片与准备中卡走 rescue（基线收尾
  // 语义），已答只读卡与折叠等待行走 releaseBlocked（与基线一致）。
  const releaseLockIconNode = R.createElement("svg", {
    width: 13, height: 13, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
    strokeLinejoin: "round", "aria-hidden": "true",
  },
    R.createElement("rect", { x: 3, y: 11, width: 18, height: 11, rx: 2 }),
    R.createElement("path", { d: "M7 11V7a5 5 0 0 1 9.9-1" }));
  const releaseLockBtn = (onClick: () => void, key: string) =>
    R.createElement("button", {
      type: "button", key, className: "qm-release-lock",
      "data-qm-release-lock": "true",
      title: "释放阻塞（若发新消息报 A task is already running，点此释放）",
      "aria-label": "释放阻塞",
      disabled: busy,
      // US-010: 二次确认——点击不再直接执行，先弹确认气泡；确定后由
      // releaseConfirmPanel 执行原 onClick（rescue / releaseBlocked 零改动）。
      // 打开时同步收起全部 header 弹层（互斥组）。
      onClick: () => {
        releaseConfirmFn.current = onClick;
        setMoreOpen(false); setCtxOpen(false); setModeOpen(false);
        setTplOpen(false); setSkipConfirmOpen(false);
        setReleaseConfirmOpen(true);
      },
      style: {
        width: 24, height: 24, padding: 0, flex: "none", lineHeight: 1,
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        borderRadius: 6, cursor: busy ? "default" : "pointer",
        border: "1px solid var(--app-warning-border, rgba(250,173,20,0.45))",
        background: "transparent",
        color: "var(--app-warning-text, #d46b08)",
      },
    }, releaseLockIconNode);

  // ── US-010: 释放阻塞二次确认气泡 ──
  // 形态对齐「跳过问卷」二次确认（标题+说明+取消/红色确定 #d92d20）。
  // 渲染在卡片根（card 已设 position:relative，top/right 贴 header 右缘），
  // 四处  共用一个气泡。注意：不引用 hdrPopPanel/hdrPopArrow——它们定义
  // 在本节点之后（const 无提升，提前引用会 TDZ 报错），样式自带同款面板/三角。
  const releaseConfirmPanel = R.createElement("div", {
    role: "dialog", "aria-label": "确认释放阻塞",
    ref: releaseConfirmRef,
    style: {
      position: "absolute", top: 34, right: 12, zIndex: 10000, width: 260,
      padding: "12px 14px",
      background: "var(--app-surface-raised, #fff)",
      border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
      borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
    },
  },
    R.createElement("div", {
      style: {
        position: "absolute", top: -5, right: 9, width: 8, height: 8,
        transform: "rotate(45deg)",
        background: "var(--app-surface-raised, #fff)",
        borderLeft: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
        borderTop: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
      },
    }),
    R.createElement("div", {
      style: { fontWeight: 600, fontSize: 13, marginBottom: 6 },
    }, "确定释放本次阻塞问卷吗？"),
    R.createElement("div", {
      style: {
        fontSize: 12, lineHeight: 1.6,
        color: "var(--app-text-secondary, inherit)",
      },
    }, "释放后问卷将按当前进度收尾，会话恢复正常问答；此操作不可撤销。"),
    R.createElement("div", {
      style: { display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 },
    },
      R.createElement("button", {
        type: "button", className: "qm-hdr-menu-item",
        style: {
          width: "auto", padding: "4px 12px", fontSize: 12, cursor: "pointer",
          border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
          borderRadius: 6, background: "transparent",
          color: "var(--app-text-secondary, inherit)",
        },
        onClick: () => { setReleaseConfirmOpen(false); releaseConfirmFn.current = null; },
      }, "取消"),
      R.createElement("button", {
        type: "button", disabled: busy,
        style: {
          padding: "4px 12px", fontSize: 12, cursor: busy ? "default" : "pointer",
          border: "none", borderRadius: 6, opacity: busy ? 0.5 : 1,
          background: "#d92d20", color: "#fff", fontWeight: 500,
        },
        onClick: () => {
          const fn = releaseConfirmFn.current;
          setReleaseConfirmOpen(false);
          releaseConfirmFn.current = null;
          if (fn) fn();
        },
      }, "确定")));
  const releaseConfirmNode = releaseConfirmOpen ? releaseConfirmPanel : null;

  // Conditional visibility: only questions whose `showIf` currently holds
  // are shown.  Navigation, the progress counter and submission all work on
  // that visible list, so a question can appear/disappear as answers change.
  const visList = visibleIndices(questions, answers);
  const totalVis = visList.length;
  const isOtherPage = visStep >= totalVis;
  const curIdx = !isOtherPage ? visList[visStep] : -1;

  // 阶段 1：`shadowStateRef` 快照写入已移除（影子比对通道被 SSE 双向同步取代）。

  // 题级计时用的"当前槽位"：真实题目用其位置 visStep，「其他意见」末页用
  // totalVis（真实题号恒 < totalVis，故永不冲突）。这样末页与普通题共享同一
  // 套"切页即清零"的逻辑，无需第二份状态。
  const stepSlot = isOtherPage ? totalVis : visStep;

  // ── 题级用时计时（2026-10-22 五次裁定）──
  // 每题独立 60s：切到下一题或退回上一题都清零重计（q0）；超时只提示、不强制
  // 不跳题（q1）；到点后计时停在该值，故**不需要每秒渲染**（q2）。
  // 「切题清零」的落点就是把起点绑到当前 visStep：`slowStep !== visStep` 即视为
  // 本题从未计过时，立刻从此刻重新起算。
  // ── 人工模式提醒（裁定：仅人工模式 + 每份问卷只弹一次）──
  //
  // Deliberately an effect rather than inline in render: it must run AFTER the
  // effective config resolves (that is what tells us the mode), and it must not
  // fire on every re-render.  `_notifiedCards` + the localStorage marker make it
  // once-per-survey even across remounts and page reloads.
  R.useEffect(() => {
    // 必须先等 effective-config 真正解析完再判断模式。
    // 首帧 `effCfg` 只有内建默认值（没有 `mode`），此时 `cfgOf("mode", …)`
    // 会回落到 prefs 镜像的默认值（manual）——于是「AI 模式」的问卷会在
    // 配置到达之前先弹一次提醒，等 setAnMode("ai") 落地已经来不及收回。
    // 真机实测的失败形态：切到 AI 模式后仍收到「有 2 道题等你作答」。
    // harness 抓不到，因为它的微任务顺序让 hydrate 先于 effect 完成。
    // 判定必须读 **配置里的 mode**，不能读 `anMode` 状态。
    // 真机探针证据：同一次渲染里 effCfg.mode 已是 "ai"，而 anMode 还是旧的
    // "manual" —— 因为 hydrate 的 setEff(c) 与 setAnMode(...) 在同一次更新里
    // 提交，effect 看到的是「新 effCfg + 旧 anMode」，于是给 AI 模式的问卷发了
    // 提醒（真实失败形态：切到 AI 后仍收到「有 2 道题等你作答」）。
    // harness 的微任务顺序让 setAnMode 先落地，所以它一直是绿的。
    const cfgModeNow = normMode(cfgOf("mode", "manual"));
    if (cfgModeNow !== "manual") return;       // AI/只用推荐 会自己推进，不需要提醒
    // 双场景（2026-11-19）：前端只在「PC 场景配置了浏览器通知」时负责弹
    // Notification；钉钉/飞书/微信由后端按页面心跳选场景发送（创建时），
    // 避免同一份问卷被前端 + 后端双重打扰。
    // 兼容旧键：effCfg 通常已由后端 resolve_effective 完成迁移（旧
    // notify_channel=browser → notify_channel_pc=browser）；但快照里新键
    // 可能缺失（如回归 harness 直接喂原始配置），此时按旧键同语义降级：
    // 旧 browser（或仅 notify_manual_mode=true）→ 前端弹；旧 IM 渠道 →
    // 前端不弹（由后端发），不再重演「页面开着时双份推送」。
    let pcChan = String(cfgOf("notify_channel_pc", "") || "");
    if (!pcChan) {
      const legacy = String(cfgOf("notify_channel", "off") || "off");
      const legacyOn = !!cfgOf("notify_manual_mode", false);
      // 旧语义：notify_channel=off 且 notify_manual_mode=true → 视同 browser
      //（布尔键的迁移链）。legacy="off" 是真值字符串，判空要用 === "off"。
      pcChan = (legacy === "browser" || ((legacy === "off" || !legacy) && legacyOn))
        ? "browser" : legacy;
    }
    if (pcChan !== "browser") return;
    if (answered || skippedAll || deadReason) return;  // 已经不在等作答
    if (!argsReady(args) || !questions.length) return; // 题还没到手
    // 用页面已有的 filledAnswer 判定（与「未作答拦截」同一套规则），
    // 避免另造一套判定导致两处结论不一致。
    const pending = visibleIndices(questions, answers)
      .filter((i: number) => !filledAnswer(answers[`q${i}`])).length;
    // 频道通知由**后端**在问卷创建时发（#91 接线，2026-11-14）：q1 裁定
    // 「关掉浏览器时只能走频道通知」，而本 effect 只在页面存活时执行。
    // 前端这里只做浏览器 Notification（Notification API 只有前端能用），
    // 避免与后端频道提醒重复推送同一份问卷。
    void notifyManualSurvey(callId, title, pending);
    // 依赖只放「判定是否还需要提醒」的量；questions 的内容变化不该重复触发，
    // 真正的去重靠 notifyManualSurvey 内部的 callId 标记。
  }, [effCfg, answered, skippedAll, deadReason, stepSlot]);

  // 阈值来自生效配置（会话覆盖 > 全局默认 > 内建）。0 = 用户关闭了提示。
  // 变化的阈值必须让 effect 重算剩余时间，否则改成更长的阈值后这一题会
  // 沿用旧起点、提前/延后触发——所以它进了依赖数组。
  const slowMs = Math.max(0, Number(cfgOf("slow_question_sec", SLOW_Q_SEC_DEFAULT)) || 0) * 1000;
  /** Same threshold, rendered: the warning text must quote the CONFIGURED
   *  number (a 5s setting must not announce "60s"). */
  const slowSecShown = Math.round(slowMs / 1000);

  R.useEffect(() => {
    // 已提交/已跳过/已失效的卡不再计题级用时（它已经不在作答阶段）。
    if (answered || skippedAll || deadReason) return undefined;
    // 「关闭」= 0 秒：用户把提示关掉了，不该再白排一个定时器。
    if (slowMs <= 0) return undefined;
    // 八次裁定（用户实测：「在『其他意见』末页等满 60 秒，没有出现超时提示」，
    // 随后裁定「末页也要算 60s」）。原实现对末页 `return undefined`，等于末页
    // 等多久都不提示——这是设计遗漏，不是偶发故障。
    // 末页复用同一套题级状态，题号槽位取 `OTHER_STEP`（= totalVis，永不与真实题号
    // 冲突），因此「末页 → 回上一题 → 再回末页」也和切题一样会清零重计。
    // 切题（含进出末页）→ 起点归零，从当前时刻重新计时。
    if (slowStep !== stepSlot) {
      setSlowStep(stepSlot);
      setSlowAt(Date.now());
      setSlowFired(false);
      return undefined;   // 下一轮 render 会以新起点继续排定时器
    }
    if (!slowAt) { setSlowAt(Date.now()); return undefined; }
    if (slowFired) return undefined;              // 已提示过且计时停在阈值
    const remain = slowAt + slowMs - Date.now();
    if (remain <= 0) { setSlowFired(true); return undefined; }
    // 单次定时器：到点只渲染一次。注意 remain 在重挂载后是**剩余**时间，
    // 所以「等 59s 后滚一下卡片」不会把等待清零（只存布尔值就会）。
    let dead = false;
    const id = setTimeout(() => { if (!dead) setSlowFired(true); }, remain);
    return () => { dead = true; clearTimeout(id); };
  }, [answered, skippedAll, deadReason, stepSlot, slowStep, slowAt, slowFired, slowMs]);

  const q = curIdx >= 0 ? questions[curIdx] : null;
  const key = `q${curIdx}`;
  const ans: QA = (curIdx >= 0 && answers[key])
    || { type: qType(q), value: qType(q) === "multi" ? [] : "", other: "" };
  const setAns = (a: QA) => {
    // Any active interaction (choosing an option / typing text) revives a
    // question the user had stepped past, so clear its skip marker.  Without
    // this, "跳过本题 → 上一步 → 重新作答" would still be rendered as
    // （用户跳过本题） in the submitted answers.
    if (gateBlocked) setGateBlocked("");   // a real answer clears the banner
    if (curIdx >= 0) markTouched(`q${curIdx}`);
    const next: Record<string, QA> = { ...answers, [key]: { ...a, skipped: false } };
    // Drop answers of questions the new selection just hid, so no stale
    // answer is submitted for a question the user can no longer see.
    const vis = visibleIndices(questions, next);
    questions.forEach((_q, i) => {
      if (vis.indexOf(i) === -1) delete next[`q${i}`];
    });
    // WRITE-THROUGH: persist synchronously inside the event handler, not just
    // via the deferred effect.  The reported field loss happened because the
    // host unmounted this instance BEFORE the passive effect flushed — the ✓
    // painted but localStorage never got the click, so the fresh instance had
    // nothing to restore.  A synchronous write makes the click durable in the
    // same tick it is made, immune to the remount race.
    mergeCardState(callId, {
      answers: reconcileWithPersisted(next, loadCardState(callId)?.answers, touchedRef.current),
    });
    setAnswers(next);
  };

  // Keep the cursor in range when a change shrinks the visible list.
  R.useEffect(() => {
    if (visStep > totalVis) setVisStep(totalVis);
  }, [totalVis, visStep]);

  /** POST and return the parsed body; throws with the server's detail. */
  const doPostJson = async (path: string, body: object): Promise<any> => {
    const resp = await fetch(apiUrl(path), {
      method: "POST", headers: authHeaders(), body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err: any = new Error((data && data.detail) || ("HTTP " + resp.status));
      err.status = resp.status;
      throw err;
    }
    return data;
  };

  /** Reconcile the live `answers` with the durable localStorage copy.  Returns
   *  the authoritative map (persisted wins for any key this instance never
   *  touched — see `reconcileWithPersisted`).  Called at submit/skip time so a
   *  host-driven remount cannot ship an all-empty survey. */
  //
  // ★ 2026-11-17（REQ-2026-0072 / 契约 §3.0）：三步顺序**不可颠倒**
  //    ① fillOptionalSkips —— 给「留空的可选题」补写 skipped_by="optional"
  //    ② reconcileWithPersisted —— 让 localStorage 里用户真实答过的覆盖①
  //    ③ sanitizeOther —— 既有净化
  //   为什么必须先补后合并：反过来的话，补写会盖掉用户在另一标签页刚作答的
  //   内容（真实丢答案）。先补只填空位，合并能纠正它。
  const authoritativeAnswers = (): Record<string, QA> =>
    sanitizeOther(reconcileWithPersisted(
      fillOptionalSkips(questions, answers),
      loadCardState(callId)?.answers, touchedRef.current));

  /** True when every visible question is still the pristine initializer (no
   *  value / other / attachment / skip).  Such a submit is almost always a lost
   *  selection (the remount bug) or an accidental empty click — never intentional. */
  /** Which VISIBLE questions are still unanswered (no value/other/att/skip)?
   *  Shared by the submit gate and the 下一步 gate so both reject identically
   *  and emit the same durable evidence (用户裁定 2026-10-21：逐题必须表态). */
  /** 未作答拦截开关（设置 → 作答 → 未作答时拦截翻页）。
   *
   *  Read LIVE from the effective config on every gate call rather than being
   *  captured once: the setting is edited in a separate React tree, and a
   *  captured constant would keep enforcing the old rule until the card
   *  remounts.  Defaulting to `true` keeps the historical behaviour for any
   *  card whose config never resolves.
   */
  const gateEnabled = (): boolean => !!cfgOf("gate_unsaved", true);

  // 可选题判定复用模块级 `isOptionalQ`（词表与后端 recommend.py 同源）。
  // ★ 不要再在这里定义第二份词表：两份副本必然漂移，那就是 AC-8 失败的开端。
  const isOptional = (q: any): boolean => isOptionalQ(q);

  const missingOf = (eff: Record<string, QA>, only?: number): number[] => {
    // 关掉拦截 = 允许空题直接前进；返回空数组让所有调用点自然放行，
    // 闸门代码本身不需要第二套分支。
    if (!gateEnabled()) return [];
    // 可选题留空不算「未作答」（2026-11-17 REQ-2026-0072）：
    // 这是「题目明明写着可为空跳过、却被必填门禁卡住」的修复点。
    // 只影响**是否拦截**；留空的可选题由 fillOptionalSkips 补写跳过条目。
    //
    // ★ visibleIndices 只算一次（首版写成在 needAns 内部反复调用，
    //   O(n) 次调用 × O(n) 次计算 = O(n²)，没有理由留一个平方复杂度）。
    const vis = new Set(visibleIndices(questions, eff));
    const needAns = (i: number) =>
      vis.has(i) && !filledAnswer(eff[`q${i}`]) && !isOptional(questions[i]);
    const out: number[] = [];
    if (typeof only === "number") {
      if (needAns(only)) out.push(only + 1);
      return out;
    }
    questions.forEach((_q, i) => { if (needAns(i)) out.push(i + 1); });
    return out;
  };

  /** Show the persistent red banner + POST one audit line.  Doubles as proof
   *  of which bundle ran: a stale pre-gate bundle can never draw this line. */
  const fireGate = (missing: number[], eff: Record<string, QA>, verb: string) => {
    // 用户裁定（2026-10-21）：红条只说「必须选择」+ 按钮指引，不出现内部术语
    // （"严格闸门拦截"）与调试指纹。指纹改挂 DOM 属性 data-qm-bundle —— 用户
    // 看不到，但仍可取证（区分「闸门没生效」vs「浏览器跑旧包」），且后端
    // /gate-block 落盘照旧带 bundle 字段。
    const nums = "第 " + missing.join("、") + " 题";
    const hint = verb === "提交"
      ? "请选择后再提交；如需跳过，请点「跳过并提交」或逐题「跳过本题」。"
      : "请选择后再继续；如需跳过，请点「跳过本题」。";
    setGateBlocked(nums + "尚未选择。" + hint);
    const visN = visibleIndices(questions, eff).length;
    void doPostJson("/question-modal/gate-block", {
      request_id: reqId, tool_call_id: callId, session_id: cardSessionId(callId),
      missing, answered: visN - missing.length, total: visN, bundle: BUNDLE_TAG,
    }).catch(() => { /* audit is best-effort */ });
  };

  const submit = async (
    effAnswers?: Record<string, QA>, allowEmpty = false,
  ): Promise<"sent" | "not-ready" | "blocked"> => {
    // 返回值的意义：调用方（尤其是自动驱动）需要区分「真的发出去了」和
    // 「根本没发」——旧实现一律返回 undefined，驱动无法判断，只能靠锁存
    // 猜，于是 reqId 暂缺时第一次尝试就永久放弃（见 QM_FIX2）。
    if (!reqId) {
      toast("warning", "问卷尚未就绪，请稍候");
      return "not-ready";
    }
    const eff = effAnswers || authoritativeAnswers();
    // 严格拦截闸门（用户裁定 2026-10-21）：只要有可见题未作答（既没选、也没
    // 显式「跳过本题」），「提交」一律无效——没有「再点一次放行」。出路只有
    // 三种：补答 / 对未答题逐题「跳过本题」/ 用「跳过并提交」显式把空白当跳过
    // 表态。allowEmpty 旁路仅保留给这两个显式出口与自动驱动。
    if (!allowEmpty) {
      const missing = missingOf(eff);
      if (missing.length) { fireGate(missing, eff, "提交"); return "blocked"; }
      setGateBlocked("");
    }
    setBusy(true);
    try {
      const d = await doPostJson("/question-modal/answer", {
        request_id: reqId, session_id: cardSessionId(callId), answers: eff,
        other: finalOther, attachments: finalOtherAtt,
      });
      if (d && d.orphan) {
        // The backend already acknowledged and dropped the record, so it
        // reports itself as released; still, sweep the session so any *other*
        // stranded survey in this chat cannot keep it locked.
        void fetch(apiUrl("/question-modal/cancel-session")
          + "?session_id=" + encodeURIComponent(cardSessionId(callId)),
          { method: "POST", headers: authHeaders() }).catch(() => {});
        converge("orphan",
          "本次问卷已失效：问卷服务在作答期间重启，原来的等待已中断。\n"
          + "无需再操作，请直接在对话中继续。", true);
        toast("info", "本次问卷已失效，已关闭");
        return "sent";          // 卡片已收敛，驱动不应再重试
      }
      // 用户裁定 q1（2026-10-22 二次）：去掉「✓ 已提交答案」顶部浮层，
      // 只保留卡片内的常驻状态行——同一件事不给两个反馈通道。
      forgetReqId(callId);
      setLocalResult(formatAnswers(questions, eff, finalOther, finalOtherAtt));
      setSubmittedAt(Date.now());
      // Fresh submission → the wait window starts now, regardless of what a
      // previous state snapshot carried.
      setPastSoft(false);
      setWaitRetired(false);
      bgDoneRef.current = false;
      pastSoftFiredRef.current = false;
      // 本实例确实从这一刻开始等 → 才允许显示等待行与常驻释放按钮。
      observedWaitRef.current = true;
      setAnswered(true);
      return "sent";
    } catch (e: any) {
      // 404 = the backend no longer has this record at all (already resolved,
      // cancelled, or never there).  Nothing is left to release, so close the
      // card instead of leaving a dead one on screen.
      if (e && e.status === 404) {
        converge("gone",
          "本次问卷已失效：后端已不再保留这条记录（可能已过期或服务曾重启）。\n"
          + "无需再操作，请直接在对话中继续。", true);
        toast("info", "本次问卷已失效，已关闭");
        return "blocked";       // 卡已失效，重试没有意义
      }
      toast("error", "提交失败: " + e.message);
      // 自动提交失败必须能重试，否则一次性锁存会把整张卡永久钉在末页
      // （用户报的「只用推荐最终卡在最后一题」）。仅复位自动驱动的那次锁存；
      // 手动提交失败不需要动它。
      if (allowEmpty) {
        autoSubmitRef.current = false;
        autoSubmitTriesRef.current += 1;
        if (autoSubmitTriesRef.current >= AUTO_SUBMIT_MAX_TRIES) {
          toast("warning",
            "自动提交连续失败 " + AUTO_SUBMIT_MAX_TRIES + " 次，已停止重试。"
            + "请手动点「提交」，或检查网络/模型限额后重试。");
        }
        setQVersion((v: number) => v + 1);   // 唤醒驱动效应再试
        return "not-ready";     // 未成功，允许驱动再试（受上限约束）
      }
      return "blocked";
    } finally { setBusy(false); }
  };

  // ── Skip THIS question only (purely local; the survey stays open) ──
  // Marks the current question as skipped, clears any partial answer to it,
  // and moves to the next visible question.  Nothing is sent to the backend
  // yet — question_modal resolves the whole survey once, on submit.
  const skipCurrent = () => {
    if (curIdx < 0) return;                 // already on the 其他意见 page
    if (gateBlocked) setGateBlocked("");     // 显式表态（跳过本题）→ 清除拦截提示
    // Abandoning this question aborts the model call still running for it, so
    // the next question can actually reach the LLM (#3).  visStepRef is still
    // the question being skipped — read it before advancing below.
    stopAnalysis(visStepRef.current);
    // Mark this question as handled so the auto-driver does not re-analyse it.
    analysedRef.current[visStepRef.current] = true;
    markTouched(`q${curIdx}`);
    setAnswers((prev) => {
      const next: Record<string, QA> = { ...prev };
      next[`q${curIdx}`] = {
        type: (prev[`q${curIdx}`] || {}).type || qType(q),
        value: ((prev[`q${curIdx}`] || {}).type || qType(q)) === "multi" ? [] : "",
        other: "",
        skipped: true,
      };
      // Drop answers of questions the change may have hidden.
      const vis = visibleIndices(questions, next);
      questions.forEach((_q, i) => { if (vis.indexOf(i) === -1) delete next[`q${i}`]; });
      return next;
    });
    setVisStep((s: number) => s + 1);
  };

  // ── 下一步 with the SAME strict gate as 提交 ──
  // 用户裁定 2026-10-21：「其他按钮不应该触发直接跳过的操作」。此前闸门只挂在
  // 末页「提交」上，逐页的「下一步」是裸 setVisStep+1，于是空白题能一路静默翻
  // 到末页——那才是真正的「不拦截」根因（用户全程点的都是「下一步」，submit()
  // 从未被触发）。现在：当前题未作答且未显式跳过 → 拒绝翻页 + 常驻红条 + 落盘。
  // 出口不变：作答，或点「跳过本题」(skipCurrent，显式表态后才允许前进)。
  const goNext = () => {
    if (isOtherPage) { submit(); return; }   // 末页交给 submit 的整卷闸门
    const eff = authoritativeAnswers();
    const missing = missingOf(eff, curIdx);
    if (missing.length) { fireGate(missing, eff, "下一步"); return; }
    if (gateBlocked) setGateBlocked("");
    setVisStep((s: number) => s + 1);
  };

  // ── Skip the WHOLE survey: resolve + collapse the card away ──
  const skipAll = async () => {
    if (!reqId) { toast("warning", "问卷尚未就绪，请稍候"); return; }
    // Abandoning the survey must stop any analysis still in flight, or the
    // parked model call keeps the chat locked after the skip (#3).
    stopAnalysis();
    setBusy(true);
    try {
      const d = await doPostJson("/question-modal/skip", {
        request_id: reqId, session_id: cardSessionId(callId),
      });
      if (d && d.orphan) {
        converge("orphan",
          "本次问卷已失效：问卷服务在作答期间重启，原来的等待已中断。\n"
          + "无需再操作，请直接在对话中继续。", true);
        toast("info", "本次问卷已失效，已关闭");
        return;
      }
      toast("info", "已跳过问卷");
      forgetReqId(callId);
      setSkippedAll(true);
      // 用户主动跳过也是一类来源，卡片要明写「谁跳的、为什么」。
      setSkipReason("用户跳过了本次问卷（在卡片上点了「跳过问卷」）");
      setLocalResult("用户跳过了本次问卷。");
      setSubmittedAt(Date.now());
      setPastSoft(false);
      setWaitRetired(false);
      bgDoneRef.current = false;
      pastSoftFiredRef.current = false;
      // 跳过路径按裁定不显示等待行（waitLineFor 对 skippedAll 返回 null），
      // 但仍记录"本实例刚结过这张卡"，让释放按钮按 q1 常驻。
      observedWaitRef.current = true;
      setAnswered(true);
    } catch (e: any) {
      if (e && e.status === 404) {
        converge("gone",
          "本次问卷已失效：后端已不再保留这条记录（可能已过期或服务曾重启）。\n"
          + "无需再操作，请直接在对话中继续。", true);
        toast("info", "本次问卷已失效，已关闭");
        return;
      }
      toast("error", "跳过失败: " + e.message);
    } finally { setBusy(false); }
  };

  // ── AI autopilot: fill the analysed question, advance, and submit ──
  //
  // Runs only in AI mode while NOT paused.  For each question on screen it
  // waits until the analysis has RESOLVED (a cached result exists, which the
  // analysis effect triggers and `runAnalysis`/the restore effect record),
  // then silently fills the model's recommendation and steps forward.  A
  // failed/empty recommendation is recorded as skipped so the loop never
  // stalls.  Reaching the 其他意见 page (every visible question resolved)
  // triggers one auto-submit.  Free-text questions take the generated
  // `choice`; attachment questions are skipped (AI cannot upload).

  R.useEffect(() => {
    // Two auto-driving modes share this loop:
    //   • "ai"        — waits for the model's per-question analysis to settle
    //                   (doneRef), then fills its `choice`.
    //   • "recommend" — never waits: the recommendation was declared by the
    //                   model while authoring the question.  It falls back to
    //                   a previously cached analysis, and skips the question
    //                   when neither exists (product decision q2), so the
    //                   loop can never stall on a missing model call.
    if (answered || (anMode !== "ai" && anMode !== "recommend") || autoPaused) return;
    // 阶段 2/3（2026-11-07 用户裁定 q0）：**自动模式下前端让位给后端**。
    //
    // 后端有自己的推进循环（`recommend.py` + `_runner_loop`），好处是关掉所有
    // 页面问卷也能走完。若前端同时也推进，同一题会被"填两次、翻两次页"
    // （两次 setVisStep 叠加），表现为跳题或越过末页。
    //
    // 判据用 `backendDown`（SSE 连通性）：这也是设计里明确要求的降级路径 ——
    // SSE 一断，本页收不到后端推送，必须自己动起来，否则用户看到的是
    // 一张永远不动的问卷。两者必须择一，不能同时进行。
    //
    // 阶段 3 起 `ai` 也搬到了后端（它要调模型，失败/限流/停摆都由后端裁决），
    // 所以这里覆盖 recommend + ai 两种自动模式；manual 仍然完全由用户驱动。
    if ((anMode === "recommend" || anMode === "ai") && !backendDown) return;
    if (!argsReady(args) || !questions.length) return;
    if (busy) return;

    if (isOtherPage) {
      // On the 其他意见 page: auto-submit once every visible question has
      // settled (success OR failure — a failed question is skipped, not a
      // reason to wait forever).  The final page itself is left empty per the
      // product decision (q2).
      if (autoSubmitRef.current) return;
      // 次数用尽 → 不再自动重试，停留在末页交给用户手动提交（裁定 q1）。
      // 没有这道门，失败后的 setQVersion 唤醒会变成无限重试，限流时会一直烧额度。
      if (autoSubmitTriesRef.current >= AUTO_SUBMIT_MAX_TRIES) return;
      // doneRef is keyed by visible POSITION (0..totalVis-1), the same space
      // `visStep`/`appliedRef` use — not by the real question index held in
      // visList.  Every position must have settled before the auto-submit.
      // 「已落定」有两个来源，缺一不可：
      //   ① doneRef —— 自动驱动处理过该位置（AI 分析落定 / recommend 填充）
      //   ② 该题本身已有答案 —— 用户**人工**答的题
      //
      // 只看 ① 会漏掉一条真实路径（2026-11-04 用户实测复现）：先人工答完
      // 几题，到末页觉得麻烦，点了「只用推荐」想让它收尾 —— 此时 doneRef
      // 是空的（人工作答不会置位），allSettled 恒假，于是永远不提交，
      // 就卡在「其他意见」。用户原话：「我在卡片的时候手动点击了只用推荐，
      // 它自动跳过了，但是现在最后的其他意见，这个又卡主了」。
      const effForGate = authoritativeAnswers();
      const allSettled = visList.every(
        (real, pos) => !!doneRef.current[pos] || filledAnswer(effForGate[`q${real}`]),
      );
      if (!allSettled) return;

      // ★ 关键：reqId 没就绪时**不要锁存、不要计数**，等它到了再试。
      //
      // 这是一处真实的竞态（2026-11-04 真机复现）：「只用推荐」是纯本地
      // 填充 + 推进，几毫秒就能把 5 题全推完；而 reqId 要等一次
      // /question-modal/resolve 往返。旧写法先 `autoSubmitRef = true` 再调
      // submit，submit 因 `!reqId` 直接 return —— 锁存已置位，之后 reqId
      // 到了也不会再提交，卡片就永久停在末页（用户报的「题都选好了，就是
      // 不自动提交」）。
      //
      // 把 reqId 放进依赖数组后，reqId 一到就会重跑本 effect，届时正常提交。
      if (!reqId) return;

      autoSubmitRef.current = true;
      // allowEmpty: the driver has already decided fill-or-skip for every
      // question on THIS instance, so the manual empty-answer safety gate must
      // not stall the unattended flow.
      void submit(undefined, true).then((r) => {
        // 没真正发出去 → 解除锁存，让 reqId 到达后的那一轮能重试。
        // 只有 "sent"（真的提交/已收敛）才保持锁存。
        if (r === "not-ready") autoSubmitRef.current = false;
      });
      return;
    }

    const qi = visStep;
    if (appliedRef.current[qi]) return;        // already handled this step
    // In "ai" mode the analysis must have landed first; in "recommend" mode
    // there is nothing to wait for.
    if (anMode === "ai" && !doneRef.current[qi]) return;

    const realIdx = visList[qi];
    const question = questions[realIdx];
    const qt = qType(question);
    // Recommendation source, in priority order (product decision q0):
    //   1. the suggestion the model attached when it authored the question;
    //   2. a cached analysis from an earlier run (a cache READ — still no
    //      model call);
    //   3. nothing → the question is skipped.
    const declared = questionRecommended(question);
    // ★ 只能取「本题」的结论，绝不能取数组第一条。
    //
    // `qResultsRef` 是按【可见位置 qi】缓存的，而 `per_question[i].index` 是
    // 【真实题号】—— 两者只有在没有隐藏题时才相等。`showIf` 一收窄可见列表，
    // 直接取 `per_question[0]` 就会把别的题的 choice 填到当前题上。
    //
    // 真机复现（2026-11-05）：3 题问卷（单选/单选/问答），切「自动分析」后
    // 提交体是 q0="乙"、q1="丁"、q2="乙" —— q2 是问答题，却拿到了第一题的
    // 选项值。用户报的「切模式后题目自动使用了推荐」就是这个串题。
    const cachedChoice = choiceForQuestion(qResultsRef.current[qi], realIdx);
    // In "ai" mode the analysis must have landed first.
    if (anMode === "ai" && !doneRef.current[qi]) return;

    appliedRef.current[qi] = true;
    const choice = declared.length
      ? declared.join("、")
      : cachedChoice;
    const usable = !!choice;

    markTouched(`q${realIdx}`);
    if (!usable) {
      // ★ 无推荐 → 标记被自动跳过（1B，2026-11-05 用户裁定 q2=甲）
      //
      // 产品决定仍然「不卡住整卷」（2026-11-04 教训：停下等 = 整卷卡死，
      // 这是更糟的失败形态），但**必须让用户看得见**：此前三题全跳过并
      // 自动提交，用户只看到「问卷自己答完了、什么都没选」。
      //
      // 三条可见化：① 本题上方提示行（noRecRef 驱动渲染）
      //            ② 末页摘要列出题号
      //            ③ toast 一次性告知
      // 数据上用 skipped_by 区分「用户主动跳过」与「无推荐被跳过」，
      // 回传里两者不再混为一谈。
      noRecRef.current[realIdx] = true;
      setNoRecVersion((v: number) => v + 1);
      toast("warning", "第 " + (realIdx + 1) + " 题没有可用的推荐，已标记为未作答");
    }
    setAnswers((prev) => {
      const next: Record<string, QA> = { ...prev };
      const key = `q${realIdx}`;
      const base = next[key] || { type: qt, value: qt === "multi" ? [] : "", other: "" };
      if (!usable) {
        // No usable recommendation → skip the question so the loop continues.
        next[key] = { ...base, type: qt, value: qt === "multi" ? [] : "", other: "",
          skipped: true, skipped_by: "no_recommend" };
      } else if (qt === "multi") {
        const opts = (question.options || []) as OptDef[];
        const norm = (x: string) => String(x).replace(/^\s*推荐\s*[·:：\-]\s*/, "").trim();
        const picked = choice.split(/[、,，]/)
          .map((s) => norm(s)).filter(Boolean)
          .map((tok) => {
            const hit = opts.find((o) => optValue(o) === tok || optLabel(o) === tok);
            return hit ? optValue(hit) : tok;
          });
        // 自动填入同样遵守「其他」互斥（2026-11-14 boss 裁定：单选+多选都
        // 互斥清理）：只有「仅选了其他」时才保留用户手写残留，选中任何
        // 普通选项都清空，避免提交出用户没表达过的组合。
        next[key] = { ...base, type: qt, value: picked,
          other: picked.length === 1 && picked[0] === OTHER ? base.other : "",
          attachments: picked.length === 1 && picked[0] === OTHER ? base.attachments : [] };
      } else if (qt === "single") {
        // Normalise a single choice onto the option's VALUE.  The model may
        // write the label (or 「推荐 · 乙」) instead of the value, and storing
        // that raw text would neither tick the row nor match `isChosen`.
        const opts = (question.options || []) as OptDef[];
        const norm = (x: string) => String(x).replace(/^\s*推荐\s*[·:：\-]\s*/, "").trim();
        const hit = opts.find((o) => optValue(o) === choice || optLabel(o) === choice)
          || opts.find((o) => optValue(o) === norm(choice) || optLabel(o) === norm(choice));
        const filled = hit ? optValue(hit) : choice;
        next[key] = { ...base, type: qt, value: filled,
          other: String(filled) === OTHER ? base.other : "",
          attachments: String(filled) === OTHER ? base.attachments : [] };
      } else {
        // Free-text: fill the generated content verbatim.
        next[key] = { ...base, type: qt, value: choice };
      }
      // Re-evaluate conditional visibility after the fill.
      const vis = visibleIndices(questions, next);
      questions.forEach((_q, i) => { if (vis.indexOf(i) === -1) delete next[`q${i}`]; });
      return next;
    });
    analysedRef.current[qi] = true;
    // Mark this position settled as well: in "recommend" mode no analysis runs,
    // so nothing else would ever set doneRef and the auto-submit gate on the
    // 其他意见 page (`visList.every(pos => doneRef[pos])`) would never open.
    doneRef.current[qi] = true;
    setVisStep((s: number) => s + 1);
    // qVersion bumps so the loop re-evaluates for the question we just moved to
    // (in "recommend" mode the analysis effect never fires, so nothing else
    // would wake this effect up).
    setQVersion((v: number) => v + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, anMode, autoPaused, busy, callId, visStep, qVersion, totalVis, args,
      // reqId 必须在内：自动提交要等它就绪（竞态修复，见末页分支注释）。
      // backendDown 必须在内（阶段 2）：它变化决定前端是"让位"还是"自己动"，
      // 不进依赖数组的话 SSE 断开后本页永远不会开始驱动。
      reqId, backendDown]);

  // ── 阶段 1：与后端权威 state 双向同步（首帧 GET + SSE 增量）─────────
  //
  // 语义分工（2026-11-07 用户裁定）：
  //   · 后端是唯一真值：answers / cursor / mode 都以它为准
  //   · 本页的操作 → POST action（自带 origin）
  //   · 收到**别人的**修改 → 覆盖本地 state（多标签一致性的来源）
  //   · 收到**自己的**回声 → 只同步 rev，不覆盖本地（否则正在输入的文本被冲掉）
  //
  // `backendDown` 是降级开关：SSE 一直连不上时置 true，本地驱动继续跑，
  // 不让后端单点故障把问卷打死（这是设计里明确要求保留的容错）。
  const remoteApplyRef = R.useRef(false);
  const revRef = R.useRef(0);
  // ★ 首帧快照是否已采纳完成。
  //
  // 为什么必须有这道闸门（2026-11-07 真机复现的真实 bug）：
  // 卡片挂载时 `anMode` 初值是内建默认 "manual"（故意的保守值，真实模式要等
  // `/effective-config` 落地）。而下面的 mode/answers/cursor 三个上报 effect
  // 会在挂载后立刻跑 —— 于是它把 "manual" 发给了后端，**把后端真实的 mode
  // 覆盖掉**。真机证据：卡片挂载后 `GET /survey-state` 的 mode 从 ai 变成 manual。
  // 后果是用户设置的自动/推荐模式在每次刷新后被静默降级，且第二个标签页
  // 会跟着被改成 manual —— 正是用户报的「模式来回 switch」家族的问题。
  //
  // 同时它也防止另一类污染：初始的空白 answers 被当成"用户清空了答案"上报。
  const surveyHydratedRef = R.useRef(false);
  // 上报用的去重表。**必须提前声明**：adopt() 在 hydrate 时要写它（见下），
  // 而 adopt 定义在 effect 内部、effect 又在上报 effect 之前跑。
  const lastPostedRef = R.useRef<Record<string, string>>({});

  R.useEffect(() => {
    if (answered || !callId) return undefined;
    let alive = true;

    /** 用后端 state 覆盖本地（只覆盖后端权威的字段）。 */
    const adopt = (st: any) => {
      if (!alive || !st) return;
      remoteApplyRef.current = true;
      // 2026-11-26 子代理模式：采纳来源标识（后端 survey-state 的 source 字段）
      if (typeof st.source === "string") setCardSource(st.source);
      // ★ 先置水合标志再处理字段：上报闸门只关心"快照已经到手"，
      // 不关心每个字段是否都成功写入。若把标记放在 try 末尾，任何一个
      // 字段处理抛错（touchedRef/mergeCardState 等）都会让标志永远为 false，
      // 后果是**该卡片此后永不向后端上报**——静默的 fail-closed，
      // 比字段写失败严重得多（harness 实测：BH2/BH2b/BH3 全变 0 请求）。
      surveyHydratedRef.current = true;
      try {
        if (Array.isArray(st.questions) && st.questions.length
            && (!questions || !questions.length)) {
          // 题面只在后端有（本地解析失败/骨架态）时补，避免覆盖本地新解析的结果
        }
        if (st.answers && typeof st.answers === "object") {
          setAnswers((prev: Record<string, QA>) => {
            const next: Record<string, QA> = { ...prev };
            Object.keys(st.answers).forEach((k) => {
              const inbound = st.answers[k];
              if (!inbound || typeof inbound !== "object") return;
              // 跳过本实例改过的键：本地是更新的真相（用户可能正在输入）
              if (touchedRef.current.has(k)) return;
              next[k] = { ...(next[k] || { type: "single", value: "", other: "" }),
                          ...inbound };
            });
            return next;
          });
          // 远端答案也要落盘，否则刷新后 localStore 又回到旧值
          mergeCardState(callId, { answers: st.answers });
        }
        if (typeof st.cursor === "number" && st.cursor >= 0) {
          setVisStep(st.cursor);
        }
        if (typeof st.mode === "string" && st.mode) {
          const m = normMode(st.mode);
          setAnMode((cur: AnMode) => (cur === m ? cur : m));
        }
        if (st.per_question && typeof st.per_question === "object") {
          Object.keys(st.per_question).forEach((k) => {
            const idx = parseInt(k, 10);
            if (!isNaN(idx) && st.per_question[k]) {
              qResultsRef.current[idx] = st.per_question[k];
            }
          });
        }
        if (st.status === "submitted") {
          // 另一个标签页已提交 → 本页直接进入已完成视图
          setSubmittedAt((v: number) => v || Date.now());
          if (st.released) mergeCardState(callId, { backendReleased: true });
          // ★ 必须同时置 answered（2026-11-09 用户报障的直接原因）。
          //
          // 用户：「查看历史卡片时，明明卡片已经正常结束了，但查看卡片却不是
          // 正常的可见答案状态，却是可以点击上下题的答题状态」。
          //
          // 根因就在这一处：后端权威 state 明确说 `status="submitted"`，
          // 但这里**只设了 submittedAt，没设 answered** → 渲染仍走答题分支
          // → 上下题按钮还在。而且它会**一直停在这个状态**（用户实测
          // 「不会自己恢复」），因为 answered 是渲染的唯一开关。
          //
          // 为什么以前没暴露：写这段时假设「提交动作都由本卡发起，本地
          // setAnswered 已经置过」。但还有三条路径能拿到 submitted 而不经过
          // 本地提交：① 另一个标签页提交后 SSE 推过来；② 卡片重挂载时
          // 首帧快照就是 submitted；③ 后端 runner 自动答完后推进来。
          // 这三种情况下 answered 从来没被置位。
          setAnswered(true);
          forgetReqId(callId);
        }
        // 后端 state 里的跳过原因（watchdog / 超时 / 释放阻塞 / 用户跳过）。
        // 主要通道是工具输出文本；这里补一条双开/SSE 增量路径，保证另一屏
        // 也能立刻看到原因，而不是只靠自己那张卡的本地推断。
        const sr = String(st.skip_reason || "").trim();
        if (sr) setSkipReason((prev: string) => prev || sr);
        // ★ 采纳完成后把「当前真实值」写进去重表，否则接下来的上报 effect
        // 会把刚采纳的值当成"本地新变化"再发回后端（回声），白白多一轮请求，
        // 在 mode 上还会跟别的标签页形成来回覆盖。
        if (typeof st.mode === "string" && st.mode) {
          lastPostedRef.current.mode = normMode(st.mode);
        }
        Object.keys(st.answers || {}).forEach((k) => {
          lastPostedRef.current["a:" + k] = JSON.stringify(st.answers[k] || {});
        });
        if (typeof st.cursor === "number") {
          lastPostedRef.current.cursor = "c:" + st.cursor;
        }
        surveyHydratedRef.current = true;
        setQVersion((v: number) => v + 1);
      } finally {
        // 让"answers 变了就发 action"的 effect 跳过这一轮（远程同步不是本地操作）
        setTimeout(() => { remoteApplyRef.current = false; }, 0);
      }
    };

    // ① 首帧快照（SSE 连上之前的窗口期靠这条）
    void fetchSurveyState(callId).then((r) => {
      if (!alive || !r || !r.found || !r.state) return;
      revRef.current = Math.max(revRef.current, r.rev);
      adopt(r.state);
    });

    // ② SSE 增量
    const close = openSurveyStream(callId, {
      onSnapshot: (rev, st) => {
        revRef.current = Math.max(revRef.current, rev);
        if (st) adopt(st);
      },
      onChange: (ev) => {
        const rev = parseInt(ev.rev || 0, 10) || 0;
        if (rev && rev <= revRef.current && ev.origin !== tabId()) return;
        revRef.current = Math.max(revRef.current, rev);
        // 自己的回声：本地已经是这个状态了，覆盖只会打断输入
        if (ev.origin && ev.origin === tabId()) return;
        adopt(ev.state);
      },
      onStatus: (ok) => {
        if (!alive) return;
        // 只在**真的变化**时 setState。线上 React 对同值 setState 会跳过重渲染，
        // 但这层守卫仍值得留：它让意图显式，也让测试环境的假 React（不做同值
        // 优化）不会因为重连循环把整卡反复重建。
        setBackendDown((prev: boolean) => (prev === !ok ? prev : !ok));
      },
    });
    return () => { alive = false; close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, callId]);

  // ── 本地 state 变化 → 上报给后端（后端裁决 + 广播给其它标签页）──────
  //
  // 三个字段分开上报，理由：后端 action 语义是"单一事实"（set_answer /
  // goto / set_mode），合并上报会让后端无法判断哪一项真的变了，也就无法
  // 只广播有意义的变化。
  //
  // ★ 上报**不**以 SSE 连通为前提（2026-11-07 真机+harness 双重实测发现）：
  //   `backendDown`（SSE 断开）绝不能再当上报闸门。SSE 只是**接收**通道，
  //   POST /survey-action 是**发送**通道，两者独立。
  //   把它们绑在一起的后果：SSE 一旦不可用，本页的每次作答都不同步给后端，
  //   后端的 state 停在旧值 → 另一个标签页、以及"关页面重开"看到的都是过时
  //   进度，双开一致性彻底失效。而 HTTP POST 明明还有效。
  //   （harness 实测：BH 组让 SSE 返 404 测降级，结果 survey-action 请求数
  //    直接变 0，正是这个绑定造成的。）
  //   `remoteApplyRef` 仍是屏障：它表示"这一轮变更来自远端采纳"，避免回声。
  R.useEffect(() => {
    // ★ 必须等首帧快照采纳完成（surveyHydratedRef）：否则会把挂载时的
    // 初始值（anMode="manual"、answers={}、visStep=0）当成"用户刚改的"
    // 上报给后端，覆盖掉真实状态。真机实测：卡片挂载后后端 mode 从 ai
    // 被静默改成 manual。
    if (answered || !callId || remoteApplyRef.current) return;
    if (!surveyHydratedRef.current) return;
    // 答案：逐键比较，只发变化的那一题
    Object.keys(answers || {}).forEach((k) => {
      const payload = JSON.stringify(answers[k] || {});
      if (lastPostedRef.current["a:" + k] === payload) return;
      lastPostedRef.current["a:" + k] = payload;
      void postSurveyActionAsync(callId, "set_answer",
                                 { key: k, answer: answers[k] });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, callId, JSON.stringify(answers)]);

  R.useEffect(() => {
    if (answered || !callId || remoteApplyRef.current) return;
    if (!surveyHydratedRef.current) return;      // 同上：别用初值污染后端
    const key = "c:" + visStep;
    if (lastPostedRef.current.cursor === key) return;
    lastPostedRef.current.cursor = key;
    void postSurveyActionAsync(callId, "goto", { cursor: visStep });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, callId, visStep]);

  R.useEffect(() => {
    if (answered || !callId || remoteApplyRef.current) return;
    if (!surveyHydratedRef.current) return;      // 同上：别用初值污染后端
    if (lastPostedRef.current.mode === anMode) return;
    lastPostedRef.current.mode = anMode;
    void postSurveyActionAsync(callId, "set_mode", { mode: anMode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, callId, anMode]);

  // ── styles: exact ApprovalCard-module values ──
  const card: any = {
    // US-010: 锚定  二次确认气泡（releaseConfirmPanel）的 absolute 定位；
    // 各卡片 return 的根 div 均用本样式（折叠行经 spread 继承）。
    position: "relative",
    background: "var(--app-surface-raised, #fff)",
    border: "1px solid var(--app-border, rgba(127,127,127,0.25))",
    borderRadius: 12,
    boxShadow: "var(--app-shadow-sm, 0 2px 8px rgba(0,0,0,0.08))",
    padding: "16px 20px",
    marginBottom: 8,
    color: "var(--app-text, inherit)",
    fontSize: 13,
  };
  const header: any = {
    marginBottom: 14, paddingBottom: 12,
    borderBottom: "1px solid var(--app-border-subtle, rgba(127,127,127,0.15))",
    display: "flex", alignItems: "center", justifyContent: "space-between",
  };
  const titleRow: any = { flex: 1, display: "flex", alignItems: "center", gap: 8 };
  const icon: any = {
    color: "var(--app-accent, #ff7f16)",
    display: "flex", alignItems: "center", flex: "none",
  };
  const titleStyle: any = { fontSize: 14, fontWeight: 600, color: "var(--app-text, inherit)" };
  const pill: any = {
    background: "var(--app-accent-soft, rgba(255,127,22,0.14))",
    borderRadius: 14, padding: "2px 10px", fontSize: 12, fontWeight: 600,
    color: "var(--app-accent-text, var(--app-accent, #ff7f16))",
    fontFamily: "SF Mono,Monaco,Consolas,monospace",
    flex: "none",
  };
  const content: any = { display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 };
  const qLabel: any = {
    fontSize: 12, color: "var(--app-text-tertiary, inherit)", fontWeight: 500,
  };
  const opts: any = { display: "flex", flexDirection: "column", gap: 8 };
  const actions: any = {
    display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center",
    paddingTop: 8,
    borderTop: "1px solid var(--app-border-subtle, rgba(127,127,127,0.15))",
  };
  const btnBase: any = {
    minWidth: 88, height: 36, fontSize: 13, fontWeight: 500, borderRadius: 8,
    padding: "0 20px", display: "inline-flex", alignItems: "center",
    justifyContent: "center", gap: 4, cursor: "pointer",
  };
  const btnSecondary: any = {
    ...btnBase, background: "transparent",
    border: "1.5px solid var(--app-border-strong, rgba(127,127,127,0.45))",
    color: "var(--app-text-secondary, inherit)", boxShadow: "none",
  };
  const btnPrimary: any = {
    ...btnBase, border: "none",
    background: "linear-gradient(135deg, var(--app-accent, #ff7f16) 0%, "
      + "var(--app-accent-active, #d96a10) 100%)",
    color: "var(--app-text-inverse, #fff)",
    boxShadow: "0 2px 8px var(--app-accent-ring, rgba(255,127,22,0.2))",
  };
  const btnRow: any = {
    ...btnBase, width: "100%", justifyContent: "flex-start",
    minWidth: 0, borderRadius: 8, fontSize: 13, padding: "6px 12px",
    background: "var(--app-surface-subtle, rgba(127,127,127,0.05))",
    border: "1px solid var(--app-border-subtle, rgba(127,127,127,0.18))",
    color: "var(--app-text-secondary, inherit)",
    // Prose-style options (a whole sentence) must wrap, not truncate.
    whiteSpace: "normal", textAlign: "left", lineHeight: 1.45,
    height: "auto", minHeight: 32, alignItems: "center",
  };
  const btnRowOn: any = {
    // Restored to the original look (user asked for options to stay as-is).
    ...btnRow,
    border: "1.5px solid var(--app-accent, #ff7f16)",
    color: "var(--app-accent, #ff7f16)",
    background: "var(--app-accent-soft, rgba(255,127,22,0.08))",
  };
  // A recommended row stays visually NEUTRAL — no accent background.  Tinting
  // it looked "selected" and caused misjudgement (#3).  The recommendation is
  // carried entirely by the「AI 推荐」badge on the LEFT, not by the row colour.
  const btnRowRec: any = {};
  // Small, quiet badge — it must not compete with the selected state (which
  // owns the accent border/text), so it uses a muted accent-on-subtle look.
  // 「AI 推荐」徽章（#2/#4）：放在选项**左侧**、带**矩形边框**更显眼。
  // 方角（borderRadius:3）+ 1.5px 实线边框 + 透明底，避免与"选中"混淆。
  const recBadge: any = {
    flex: "none", marginRight: 8, fontSize: 10, lineHeight: "15px",
    padding: "0 5px", borderRadius: 3, whiteSpace: "nowrap",
    color: "var(--app-accent, #ff7f16)",
    background: "transparent",
    border: "1.5px solid var(--app-accent, #ff7f16)",
  };
  // Compact controls must match the option-row metrics exactly:
  // option rows are 32px tall with 13px text, so inputs/textareas do too.
  const inputStyle: any = { height: 32, fontSize: 13, borderRadius: 8 };
  const textAreaStyle: any = { fontSize: 13, borderRadius: 8, lineHeight: 1.5 };

  const isChosen = (opt: OptDef): boolean => {
    const val = optValue(opt);
    return ans.type === "multi"
      ? Array.isArray(ans.value) && ans.value.indexOf(val) !== -1
      : ans.value === val;
  };
  const otherActive = isChosen(OTHER);

  const toggle = (opt: OptDef) => {
    if (answered || busy) return;
    const val = optValue(opt);
    if (ans.type === "multi") {
      const cur = Array.isArray(ans.value) ? ans.value.slice() : [];
      const i = cur.indexOf(val);
      if (i === -1) cur.push(val); else cur.splice(i, 1);
      // 「其他」与普通选项互斥（2026-11-14 boss 裁定：单选+多选都做互斥清理，
      // 不再允许「选项 + 其他」并存）。只要选中了任一普通选项，「其他」里
      // 的文字与附件就一并失效；仅当只选了「其他」本身时才保留输入。
      // 取消「其他」= 这个自由文本入口不再被选中，用户在里面写过的文字与
      // 附件都随之失效。只清 other 不清 attachments 会出现「选了甲却带着
      // 附件」，同样是把用户没表达的内容当成答案发出去。
      const keepOther = cur.length === 1 && cur[0] === OTHER;
      setAns({
        ...ans, value: cur,
        other: keepOther ? ans.other : "",
        attachments: keepOther ? ans.attachments : [],
      });
    } else {
      // ★ 2026-11-14 用户报障（单选专用的漏清 bug）：
      // 「点击其他，填入了文字，然后发现不需要选择其他，选了其他选项，但是
      //  提交后发现问卷的答案里还有其他的文字内容」
      //
      // 原实现单选只改 `value`，`other` 原样保留 → 提交时 `q1 [单选] 甲
      // （其他：我写的文字）`，模型会读成「用户选了甲并补充了这句话」，
      // 而用户实际并没有补充。多选分支早已做了这个清理，单选漏了。
      //
      // 选回「其他」时必须保留已输入的文字（用户可能只是点别处再点回来），
      // 所以用 `val === OTHER` 而不是无条件清空。
      const keepOther = val === OTHER;
      setAns({
        ...ans, value: val,
        other: keepOther ? ans.other : "",
        attachments: keepOther ? ans.attachments : [],
      });
    }
  };

  // `recommended` draws a「AI 推荐」badge on the LEFT of the row (#2) — it shows
  // whenever the question carries a recommendation AND the user has the badge
  // enabled (settings → 作答 → 显示 AI 推荐标记).  The badge is a sibling SPAN
  // before the label, so the button's text content stays exactly `label` (plus
  // the ✓ prefix) — harness assertions that match option text keep working.
  //
  // Only the VISUAL badge is gated; `recommended` still drives「只用推荐」
  // driving, so turning the badge off can never change behaviour.
  const showRecBadge = !!cfgOf("show_recommend_badge", true);
  // 徽章位置（c1）与外观（c2）也是显示配置：位置决定徽章排在文字前还是后，
  // 外观决定圆角。两者都只影响渲染，不碰数据层。
  const badgeOnRight = cfgOf("badge_position", "left") === "right";
  const badgeRound = cfgOf("badge_style", "rect") === "round";
  const badgeNode = (recommended?: boolean) =>
    (recommended && showRecBadge)
      ? R.createElement("span", {
          key: "rec", className: "qm-rec-badge", "data-qm-rec": "true",
          style: badgeRound ? { ...recBadge, borderRadius: 999 } : recBadge,
        }, "AI 推荐")
      : null;
  /** 选项自动编号（c4）：默认开。关闭后连显示前缀也没有，回传值本来就不带编号。 */
  const numberOn = !!cfgOf("auto_number_options", true);
  /** 推荐项底色（c3）：默认关。开启时给推荐行一层淡淡的强调底色。 */
  const highlightRec = !!cfgOf("highlight_recommended", false);
  const btnRowRecTint = { background: "var(--app-accent-faint, rgba(255,127,22,0.08))" };

  const optionRow = (
    label: string, active: boolean, onClick: () => void, k: string,
    recommended?: boolean,
    // 选项编号（2026-10-23 用户裁定：`1. 2. 3.`，**仅卡片显示**）。
    // 刻意只进显示层：回传值、recommended 匹配、「只用推荐」的勾选、历史卡片
    // 全都仍用选项原文 —— 编号一旦进数据层，出题时标注的推荐会集体失配。
    // 「其他」不编号：它是插件注入的自由文本入口，不属于模型给出的候选集。
    num?: number,
  ) =>
    R.createElement("button", {
      key: k, type: "button", disabled: answered || busy,
      // A recommended row is NEUTRAL like any other (#3): no accent tint, so
      // colour never reads as "already selected".  All recommendation signal
      // lives in the left badge.  btnRowRec is intentionally empty (kept so a
      // future tweak has one obvious home).
      // 推荐项底色（c3）：默认关闭——只用徽章表达，避免被误读成「已选中」。
      style: (recommended && highlightRec)
        ? { ...(active ? btnRowOn : btnRow), ...btnRowRecTint }
        : (active ? btnRowOn : btnRow),
      onClick,
    },
      // 徽章位置可配（c1）：默认在选项文字左侧。
      badgeOnRight ? null : badgeNode(recommended),
      R.createElement("span", {
        style: { flex: 1, minWidth: 0, whiteSpace: "normal", textAlign: "left" },
      }, (active ? "✓ " : "") + (num && numberOn ? num + ". " : "") + label),
      badgeOnRight ? badgeNode(recommended) : null);

  // ── not ready yet: loading skeleton ──
  //
  // The host mounts this card as soon as the tool call is announced, while
  // the arguments are still streaming in (empty → fragments → whole JSON).
  // Rendering the form at that point showed a bogus degenerate page
  // (「其他意见 1/1」) for as long as the model took to emit its questions —
  // the reported "卡片先出现、选项 3-10 秒后才出".  Keep the frame, show that
  // we are preparing, and never expose the nonsense intermediate state.
  //
  // Gated on `!answered` so a card rendered from history (whose result is
  // already known) still shows its answer instead of a skeleton.
  if (!answered && !argsReady(args)) {
    return R.createElement("div", { style: card, className: "qm-card", "data-qm-card": "true", "data-qm-card-id": callId },
      R.createElement("div", { style: header, className: "qm-header" },
        R.createElement("div", { style: titleRow },
          titleIconNode(R),
          R.createElement("span", { style: titleStyle, className: "qm-title" }, title)),
        R.createElement("div", {
          style: { display: "flex", alignItems: "center", gap: 6, flex: "none" },
        },
          // US-005: 释放入口收口到 header  icon（原底部「释放本次问卷」
          // 按钮移除，不留多套并存）。准备中的卡同样会把会话锁死，越过
          // stuck 阈值后必须仍有唯一逃生口；点击走基线 rescue 逻辑
          // （converge 收尾 + toast，语义与 334ad7b 逐字一致）。
          stuck ? releaseLockBtn(rescue, "qm-release-lock-prep") : null,
          R.createElement("span", { style: pill }, "准备中"))),
      R.createElement("div", {
        style: { ...content, color: "var(--app-text-tertiary, inherit)", fontSize: 12 },
      }, "正在准备题目…"),
      // US-010:  二次确认气泡挂卡片根。
      releaseConfirmNode);
  }

  // ── answered: read-only result view ──
  if (answered) {
    // ── 提交后的**常驻状态行**（2026-10-22 四次裁定：后台计时，前台不读秒）──
    // 存在性由 waitLineFor 决定、文案由 waitPhaseText 决定（真相源唯一，两条
    // 渲染路径不漂移）。关键：这里**不再有任何秒数** —— 渲染不依赖时间，所以
    // 整个等待期内本行只在「越过阻塞阈值」那一次重渲染，其余时间卡片完全静止。
    // 抽成 hook-free 助手（harness 的 FakeReact 不执行嵌套组件，与 btnRow 同源）。
    const waitHintNode = () => {
      const line = waitLineFor({
        submittedAt, deadReason, releasedNote, skippedAll,
        // retired = 后台计时到寿命上限 → 整行退休（也覆盖「判定成功后等到退休」
        // 那条路径：判定成功只停轮询、不改视图）。
        retired: waitRetired, pastSoft,
        // observed = 本实例真的在等这段。历史卡（提交超出寿命窗口）为 false，
        // 绝不显示「模型处理中」，也不挂释放按钮（用户裁定 q1=分情况）。
        observed: !!observedWaitRef.current,
      });
      if (!line) return null;
      return R.createElement("span", {
        className: "qm-wait-hint",
        // data-qm-wait / data-qm-phase 保留为**取证锚点**：用户报障时可直接查
        // 这一行是否由 React 渲染、当前处于哪个阶段，不用再猜"跑的是不是旧包"。
        "data-qm-wait": callId,
        "data-qm-phase": line.phase,
        style: { fontSize: 12, lineHeight: 1.5,
                 color: line.phase === "stalled"
                   ? "var(--app-warning-text, #d46b08)"
                   : "var(--app-text-secondary, inherit)" },
        title: "问卷已提交并放行，agent 正在生成回复（后台计时，不占用页面）",
      }, waitPhaseText(line.phase));
    };

    // 释放按钮的可见性（用户裁定 q1=**分情况**）：只有**本实例真的在等这段**
    // （刚提交过，或挂载了一张仍在寿命窗口内的近期卡）才常驻；纯历史卡不显示，
    // 避免满屏已作答卡都挂一个「释放阻塞」。
    const showRelease = !!observedWaitRef.current;

    // Whole survey skipped → collapse to a single summary line the user can
    // expand to review the questions again.  An ordinary submit keeps the
    // full read-only card.
    if (skippedAll && !expanded) {
      return R.createElement("div", {
        style: {
          ...card, padding: "8px 14px", marginBottom: 8,
          display: "flex", alignItems: "center", gap: 8,
        },
        className: "qm-card", "data-qm-card": "true", "data-qm-card-id": callId,
      },
        R.createElement("span", {
          style: { color: "var(--app-text-tertiary, inherit)", fontSize: 12 },
        }, "›"),
        R.createElement("span", { style: { fontSize: 13, fontWeight: 500 } },
          deadReason ? "问卷已失效" : "已跳过问卷"),
        // 跳过原因（用户裁定 2026-11-08 第 1 项）：折叠行也要能看出「为什么」，
        // 不能只剩光秃秃的「跳过」。用 warning 色与状态字区分，且不撑破布局。
        skipReason
          ? R.createElement("span", {
              "data-qm-skip-reason": "true",
              style: { flex: 1, minWidth: 0, fontSize: 12,
                       color: "var(--app-warning-text, #d46b08)",
                       overflow: "hidden", textOverflow: "ellipsis",
                       whiteSpace: "nowrap" },
              title: skipReason,
            }, skipReason)
          : null,
        // ── 卡片标题（2026-11-14 修复「标题被压成竖排一字一行」）──────────
        //
        // 根因：这里曾写 `flex: releasedNote ? 0 : (skipReason ? 0 : 1)`。
        // `flex: 0` 是**数值简写**，等价 `flex-grow:0; flex-shrink:1;
        // flex-basis:0%` —— `flex-basis:0%` 直接让宽度基准归零，再配合
        // 外层 `white-space:nowrap` 就把它压成「钉/钉/提/醒/验/证/方/式」
        // 一列竖排（用户截图形态）。
        //
        // 正确写法：需要「按内容占宽、但空间不足时可收缩」时用
        // `flex:"0 1 auto"`（grow=0 不抢空间、shrink=1 可收缩、basis=auto
        // 按内容宽度）。**绝不能写数值 `0`**——那会把 basis 变成 0%。
        // 同时补 `minWidth:0 + 省略号`：标题极长时该收缩就收缩并打点，
        // 绝不允许靠"压到 0 宽"这种副作用来腾空间。
        R.createElement("span", {
          style: {
            ...titleStyle,
            flex: (releasedNote || skipReason) ? "0 1 auto" : 1,
            minWidth: 0,
            overflow: "hidden", textOverflow: "ellipsis",
            whiteSpace: "nowrap", opacity: 0.75,
          },
          title,
        }, title),
        releasedNote
          ? R.createElement("span", {
              style: { flex: 1, minWidth: 0, fontSize: 12,
                       color: "var(--app-text-secondary, inherit)" },
            }, releasedNote)
          : waitHintNode(),
        R.createElement("button", {
          type: "button",
          style: {
            ...btnSecondary, minWidth: 0, height: 26, padding: "0 10px", fontSize: 12,
          },
          onClick: () => setExpanded(true),
        }, "展开"),
        // Escape hatch for the「already finished but the chat is still locked」
        // shape: the card can be settled while the agent's Future was never
        // actually resolved (orphaned record / cross-generation reload / race),
        // so the chat keeps answering 409 and the user has nothing left to
        // click.  This entry therefore survives the answered state; it only
        // runs on an explicit click (never automatically), so a healthy run is
        // never cancelled behind the user's back.
        // 用户裁定 q1=**分情况**：本实例真的在等这段才常驻；纯历史卡不显示。
        // US-005: 释放入口收口到行尾  icon（原「释放阻塞」按钮移除）。
        showRelease ? releaseLockBtn(releaseBlocked, "qm-release-lock-fold") : null,
        // US-010:  二次确认气泡挂卡片根（折叠行经 card spread 已有 relative）。
        releaseConfirmNode);
    }
    return R.createElement("div", { style: card, className: "qm-card", "data-qm-card": "true", "data-qm-card-id": callId },
      R.createElement("div", { style: { ...header, marginBottom: 8, paddingBottom: 8 } },
        R.createElement("div", { style: titleRow },
          titleIconNode(R),
          R.createElement("span", { style: titleStyle }, title)),
        R.createElement("div", {
          style: { display: "flex", alignItems: "center", gap: 6, flex: "none" },
        },
          // US-005: 释放入口收口到 header  icon（原底部「释放阻塞」按钮
          // 移除，不留多套并存）；出现条件沿用 showRelease 判定。
          showRelease ? releaseLockBtn(releaseBlocked, "qm-release-lock-ans") : null,
          R.createElement("span", { style: { ...pill, color: deadReason
              ? "var(--app-warning-text, #d46b08)"
              : "var(--app-success-text, #389e0d)" } },
            deadReason ? "已失效" : (skippedAll ? "已跳过" : "已完成")))),
      // 展开后的只读卡：单独一节醒目「跳过原因」，便于复盘自动模式整卷跳过。
      // 与折叠行共用同一个 skipReason（真相源唯一），不在此另做解析。
      skippedAll && (skipReason || deadReason)
        ? R.createElement("div", {
            "data-qm-skip-reason-block": "true",
            style: {
              marginBottom: 8, padding: "8px 12px", fontSize: 12, lineHeight: 1.6,
              background: "var(--app-warning-bg, rgba(212,107,8,0.08))",
              border: "1px solid var(--app-warning-text, #d46b08)",
              borderRadius: 6,
              color: "var(--app-warning-text, #d46b08)",
            },
          },
            R.createElement("span", { style: { fontWeight: 600 } }, "跳过原因："),
            String(skipReason || deadReason || "问卷已失效/跳过"))
        : null,
      R.createElement("pre", {
        style: {
          margin: 0, padding: "10px 12px", whiteSpace: "pre-wrap",
          wordBreak: "break-word", fontSize: 12, lineHeight: 1.6,
          background: "var(--app-surface-subtle, rgba(127,127,127,0.05))",
          border: "1px solid var(--app-border-subtle, rgba(127,127,127,0.18))",
          borderRadius: 6,
          color: "var(--app-text-secondary, inherit)",
          fontFamily: "SF Mono,Monaco,Consolas,monospace",
        },
      }, skippedAll
        // Whole-survey skip *or* a dead survey → show the notice, then the
        // questions so the record still reads sensibly.  Prefer the caller's
        // exact notice (`localResult`): the generic "已跳过本次问卷" would
        // mislabel a host-stop release, which does NOT hand the answers back.
        ? (localResult
            ? localResult + "\n\n" + summarizeQuestions(questions)
            : "已跳过本次问卷。\n\n" + summarizeQuestions(questions))
        : (localResult || recovered || outputText
           // Inline output was folded away and the backend no longer has the
           // result (restart cleared the in-memory cache).  Say so plainly
           // rather than leaking the host's English pointer stub.
           || "本条问卷的回答已不在插件缓存中（插件可能已重启）。\n"
              + "完整内容可在会话记录/历史中查看。\n\n"
              + summarizeQuestions(questions))),
      skippedAll && expanded
        ? R.createElement("div", { style: actions },
            R.createElement("button", {
              type: "button", style: btnSecondary, onClick: () => setExpanded(false),
            }, "收起"))
        : null,
      // Same escape hatch as the collapsed row: an answered card does NOT
      // guarantee the agent was unparked, so keep a manual release available.
      R.createElement("div", { style: { ...actions, marginTop: 8, gap: 10 } },
        releasedNote
          ? R.createElement("span", {
              style: { flex: 1, fontSize: 12, lineHeight: 1.5,
                       color: "var(--app-text-secondary, inherit)" },
            }, releasedNote)
          : waitHintNode()),
      // US-010:  二次确认气泡挂卡片根。
      releaseConfirmNode);
  }

  // 题级超时是否成立（七次裁定：这是横幅唯一的常规触发条件）。
  // 必须带 `slowStep === visStep` —— 切题后 effect 里的 setSlowFired(false) 晚于
  // 渲染，只看 slowFired 会让切题第一帧沿用上一题的结论（[AS10] 钉死过这一帧）。
  // 八次裁定后末页也计时，故不再排除 isOtherPage；比较口径统一用 stepSlot。
  const slowActive = slowFired && slowStep === stepSlot;

  /** 1B：本题是「因为没有推荐」被自动跳过的 → 在题干下方给一条常驻提示。
   *  之前这种题被静默标 skipped 并提交，用户只看到问卷自己答完了。
   *  `noRecVersion` 参与判定是为了建立渲染依赖：ref 变化本身不触发重渲染，
   *  必须有这个 state 才能让提示在同一轮就出现。 */
  const noRecNote = (!answered && !isOtherPage && noRecVersion >= 0 && noRecRef.current[curIdx])
    ? R.createElement("div", {
        key: "norec", className: "qm-norec-note", "data-qm-norec": "true",
        style: {
          marginTop: 8, padding: "6px 9px", borderRadius: 6, fontSize: 12,
          lineHeight: 1.5,
          background: "var(--app-warning-faint, rgba(255,166,0,0.10))",
          border: "1px solid var(--app-warning-border, rgba(255,166,0,0.35))",
          color: "var(--app-text-secondary, #6b6b6b)",
        },
      }, "本题没有可用的推荐，已标记为未作答（可手动选择后继续）")
    : null;

  /** 1B：末页提交前，把「无推荐被跳过」的题号明确列出来。 */
  const noRecList = Object.keys(noRecRef.current)
    .map((k) => Number(k))
    .filter((i) => noRecRef.current[i] && Number.isFinite(i))
    .sort((a, b) => a - b);
  const noRecSummary = (isOtherPage && noRecList.length)
    ? R.createElement("div", {
        key: "norec-sum", className: "qm-norec-sum", "data-qm-norec-sum": "true",
        style: {
          marginTop: 10, padding: "7px 10px", borderRadius: 6, fontSize: 12,
          lineHeight: 1.5,
          background: "var(--app-warning-faint, rgba(255,166,0,0.10))",
          border: "1px solid var(--app-warning-border, rgba(255,166,0,0.35))",
          color: "var(--app-text-secondary, #6b6b6b)",
        },
      }, "第 " + noRecList.map((i) => i + 1).join("、") +
         " 题没有可用推荐，已按未作答提交")
    : null;

  // ── open: question body ──
  let body: any = null;
  if (isOtherPage) {
    body = R.createElement("div", null,
      R.createElement("div", { style: qLabel }, "其他意见（可选）"),
      noRecSummary,
      R.createElement(TextArea, {
        rows: 2, placeholder: "补充意见（可选，可粘贴图片/文件）",
        value: finalOther,
        style: textAreaStyle,
        onChange: (e: any) => setFinalOther(e.target.value),
        onPaste: (e: any) => onPasteFiles(e, "final", "final"),
      }),
      AttachRow({
        R, files: finalOtherAtt, disabled: answered || busy,
        uploading, error: attError, onPick: () => openPicker("final", "final"),
        onRemove: (i: number) => setFinalOtherAtt((prev) => prev.filter((_, j) => j !== i)),
      }));
  } else if (q && qType(q) === "text") {
    body = R.createElement("div", null,
      R.createElement("div", { style: { ...qLabel, fontSize: 13, color: "var(--app-text, inherit)" } }, qTitle(q, curIdx)),
      noRecNote,
      R.createElement(TextArea, {
        rows: 2, placeholder: "请输入...（可直接粘贴图片/文件）",
        value: typeof ans.value === "string" ? ans.value : "",
        style: textAreaStyle,
        onChange: (e: any) => setAns({ ...ans, value: e.target.value, other: "" }),
        onPaste: (e: any) => onPasteFiles(e, "q", key),
      }),
      AttachRow({
        R, files: ans.attachments || [], disabled: answered || busy,
        uploading, error: attError, onPick: () => openPicker("q", key),
        onRemove: (i: number) => setAns({
          ...ans, attachments: (ans.attachments || []).filter((_, j) => j !== i),
        }),
      }));
  } else if (q) {
    // Recommendations are QUESTION-level (see questionRecommended).  They show
    // in every mode — the badge is information, not a mode affordance.
    // #1 fallback: when the model did NOT declare `recommended` for this
    // question but an AI analysis result for it exists (cached or just
    // restored), use the analysis' choice as the recommendation source, so
    // the badge appears whenever there IS a defensible recommendation on
    // screen — matching「一般情况下都应该出现 AI 推荐」.
    const recs0 = questionRecommended(q);
    // 徽章的兜底同样必须取「本题」的 choice。`curIdx` 是当前题的真实题号
    // （`visList[visStep]`），据此匹配而不是取 `per_question[0]`——否则含
    // 隐藏题时徽章会标到不属于它的选项上（与驱动串题同源，2026-11-05）。
    const fallbackChoice = choiceForQuestion(anResult, curIdx);
    const recs = recs0.length ? recs0
      : (fallbackChoice ? [fallbackChoice] : recs0);
    const rows: any[] = (q.options || []).map((opt, i) =>
      optionRow(optLabel(opt), isChosen(opt), () => toggle(opt), "o" + i,
        isRecommendedOption(q, opt, recs), i + 1));
    rows.push(optionRow("其他", otherActive, () => toggle(OTHER), "other"));
    if (otherActive) {
      rows.push(R.createElement(Input, {
        key: "oi", placeholder: "请填写（可直接粘贴图片/文件）", value: ans.other,
        style: { ...inputStyle, marginTop: 2 },
        onChange: (e: any) => setAns({ ...ans, other: e.target.value }),
        onPaste: (e: any) => onPasteFiles(e, "q", key),
      }));
      // Attachments ride with the「其他」answer — the user's original ask was
      // to be able to attach a file when explaining "其他" / "其他意见".
      rows.push(AttachRow({
        key: "oa", R, files: ans.attachments || [], disabled: answered || busy,
        uploading, error: attError, onPick: () => openPicker("q", key),
        onRemove: (i: number) => setAns({
          ...ans, attachments: (ans.attachments || []).filter((_, j) => j !== i),
        }),
      }));
    }
    body = R.createElement("div", null,
      R.createElement("div", { style: { ...qLabel, fontSize: 13, color: "var(--app-text, inherit)" } }, qTitle(q, curIdx)),
      noRecNote,
      R.createElement("div", { style: { ...opts, marginTop: 8 } }, rows));
  }

  const total2 = totalVis + 1;
  const stepLabel = isOtherPage ? total2 + "/" + total2 : (visStep + 1) + "/" + total2;

  // ── US-001: header 弹出层（「更多」菜单 + 「查看上下文」气泡）──
  // 纯增量控件：不移除、不改变任何现有 header 控件与底部按钮的行为。
  // US-003 起「选择模板」菜单项已接通原模板选择界面（TemplatePickList）；
  // 其余菜单项仍为占位（后续 story 接通 skipCurrent/submit/skipAll）；
  // 气泡展示占位文案（本版不接后端）。
  const hdrIconBtn = (label: string, active: boolean, onClick: () => void, icon: any, opts?: { text?: boolean }) =>
    R.createElement("button", {
      type: "button", title: label, "aria-label": label,
      onClick,
      style: {
        ...(opts?.text
          ? { width: "auto", padding: "0 7px" }
          : { width: 24, padding: 0 }),
        height: 24, flex: "none", lineHeight: 1,
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        borderRadius: 6, cursor: "pointer",
        border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
        background: active
          ? "var(--app-surface-subtle, rgba(127,127,127,0.10))"
          : "transparent",
        color: "var(--app-text-secondary, inherit)",
      },
    }, icon);
  // 更多：文字「更多」+ 下拉小箭头 ▾（US-011：由三点图标改为文字，随主题色）。
  const moreLabelNode = R.createElement("span", {
    style: { display: "inline-flex", alignItems: "center", gap: 3 },
  },
    R.createElement("span", { style: { fontSize: 12, lineHeight: 1 } }, "更多"),
    R.createElement("span", {
      style: { fontSize: 10, color: "var(--app-text-tertiary, inherit)" },
    }, "▾"));
  // 查看上下文：圆圈 i。
  const ctxIconNode = R.createElement("svg", {
    width: 14, height: 14, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
    strokeLinejoin: "round", "aria-hidden": "true",
  },
    R.createElement("circle", { cx: 12, cy: 12, r: 10 }),
    R.createElement("path", { d: "M12 16v-4" }),
    R.createElement("path", { d: "M12 8h.01" }));
  // 弹出面板通用样式：贴 header 右侧（top 30 / right 0）、带小三角，
  // 沿用与卡片同源的表面/边框 CSS 变量体系。
  const hdrPopPanel: any = {
    position: "absolute", top: 30, right: 0, zIndex: 10000, minWidth: 168,
    background: "var(--app-surface-raised, #fff)",
    border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
    borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
  };
  const hdrPopArrow: any = {
    position: "absolute", top: -5, right: 9, width: 8, height: 8,
    transform: "rotate(45deg)", background: "var(--app-surface-raised, #fff)",
    borderLeft: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
    borderTop: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
  };
  // 「更多」菜单项：占位项点击仅收起菜单；接通项传自己的 onClick。
  // disabled 时置灰且按钮原生不响应（对齐原模板胶囊的 disabled 语义）。
  const hdrMenuItem = (label: string, opts?: { onClick?: () => void; disabled?: boolean; title?: string }) =>
    R.createElement("button", {
      type: "button", key: label, className: "qm-hdr-menu-item", role: "menuitem",
      onClick: opts && opts.onClick ? opts.onClick : () => { setMoreOpen(false); },
      disabled: opts ? !!opts.disabled : false,
      title: opts && opts.title ? opts.title : undefined,
      style: {
        display: "flex", alignItems: "center", justifyContent: "space-between",
        gap: 8, width: "100%", textAlign: "left",
        cursor: opts && opts.disabled ? "default" : "pointer",
        padding: "7px 12px", fontSize: 12, border: "none", background: "transparent",
        color: "var(--app-text, inherit)",
        whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 260,
        opacity: opts && opts.disabled ? 0.5 : 1,
      },
    },
      R.createElement("span", {
        style: { overflow: "hidden", textOverflow: "ellipsis" },
      }, label),
      // US-010: 每项右侧淡色「›」提示「可点击进入/执行」（boss 反馈 4）；
      // disabled 项不显示箭头，避免暗示可点。
      (!opts || !opts.disabled) ? R.createElement("span", {
        "aria-hidden": "true",
        style: {
          flex: "none", fontSize: 12, lineHeight: 1,
          color: "var(--app-text-tertiary, inherit)",
        },
      }, "›") : null);
  // US-003: 当前模板名（菜单项文案随选择实时同步；取值逻辑同原胶囊）。
  const tplCur = (templates || []).find((t: any) => t.id === tplId);
  const tplLabel = tplCur ? tplCur.name : "默认模板";
  const hdrMoreMenu = R.createElement("div", { style: hdrPopPanel, role: "menu", className: "qm-hdr-pop" },
    R.createElement("div", { style: hdrPopArrow }),
    hdrMenuItem("选择模板（当前：" + tplLabel + "）", {
      disabled: answered || busy,
      onClick: () => {
        // US-003: 接通原模板选择界面——收起菜单与其余弹层，展开模板选择面板。
        setMoreOpen(false);
        setCtxOpen(false);
        setModeOpen(false);
        setSkipConfirmOpen(false);   // US-004: header 弹出层互斥
        setReleaseConfirmOpen(false);   // US-010: 释放确认气泡并入互斥组
        setTplOpen(true);
      },
    }),
    // US-004: 跳过类菜单项接通——复用原底部按钮的 skipCurrent/submit/skipAll
    // 逻辑，只改触发入口；语义（allowEmpty / 空答卷闸门 / busy 防重复）不变。
    hdrMenuItem("跳过本题", {
      // 与原底部按钮对齐：busy 防重复；末页（其他意见页）没有当前题可跳，
      // skipCurrent 无意义 → 置灰（原按钮此时文案变「跳过并提交」）。
      disabled: answered || busy || isOtherPage,
      onClick: () => { setMoreOpen(false); skipCurrent(); },
    }),
    hdrMenuItem("跳过并提交", {
      // 与原底部按钮的 whole/末页分支等价：明确的提交意图，
      // 不套空答卷闸门（allowEmpty=true），空白按跳过表态一并提交。
      disabled: answered || busy,
      onClick: () => { setMoreOpen(false); submit(undefined, true); },
    }),
    hdrMenuItem("跳过问卷", {
      // US-004: 不可逆动作不再直接执行——收起菜单，弹二次确认气泡，
      // 确认后才调用原 skipAll。title 保留原按钮的不可恢复警示语义。
      disabled: answered || busy,
      title: "跳过后本次问卷立即结束，未答题目不再收集，不可恢复",
      onClick: () => {
        setMoreOpen(false);
        setSkipConfirmOpen(true);
        setReleaseConfirmOpen(false);   // US-010: 释放确认气泡并入互斥组
      },
    }));
  // 「查看上下文」气泡（US-005）：demo v5 形态。本版为**纯前端占位示例**——
  // 发起原因与最近上下文都是静态示例文案，不调用任何后端接口、不读真实
  // 会话数据；后端零改动（真实接入待走法 b 的宿主读取途径确证后另批）。
  const hdrCtxBubble = R.createElement("div", {
    // US-012: 面板挂 qm-actions 行容器（demo v5 参照系）；ref 供外部点击
    // 关闭判定（点面板内部不关闭）。width 固有宽 + maxWidth 视口-44px 防溢出。
    ref: hdrCtxPanelRef,
    role: "dialog", "aria-label": "查看上下文", className: "qm-hdr-pop",
    style: { ...hdrPopPanel, width: "300px", maxWidth: "calc(100vw - 44px)", padding: "10px 12px", fontSize: 12 },
  },
    R.createElement("div", { style: hdrPopArrow }),
    R.createElement("div", {
      style: { fontWeight: 600, marginBottom: 6,
               color: "var(--app-accent-text, var(--app-accent, #ff7f16))" },
    }, "问卷发起原因"),
    R.createElement("div", {
      style: {
        background: "var(--app-accent-soft, rgba(255,127,22,0.16))",
        borderRadius: 6, padding: "8px 10px", marginBottom: 8, lineHeight: 1.55,
      },
    }, "发布「费用报销-部门审批」流程前，需要确认差旅费报销上限是否调整为 "
       + "5000 元/次。（示例数据，本版不接后端）"),
    R.createElement("div", {
      style: { color: "var(--app-text-secondary, inherit)", lineHeight: 1.55 },
    },
      R.createElement("b", {
        style: { color: "var(--app-text, inherit)", fontWeight: 600 },
      }, "最近上下文："),
      R.createElement("br"),
      "用户：把报销流程里的差旅标准改一下，然后走发布。",
      R.createElement("br"),
      "助手：好的，发布前需要与您确认 2 个关键参数。"),
    R.createElement("div", {
      style: { marginTop: 8, fontSize: 11, color: "var(--app-text-tertiary, inherit)" },
    }, "来自本次问卷创建时的会话快照 · 仅本会话可见"));
  // US-003: 「选择模板」弹层——复用原模板选择列表（TemplatePickList），
  // 挂在 headerPopups 容器内共享外部点击关闭；与 更多/上下文/模式 互斥。
  const hdrTplPanel = R.createElement("div", {
    // US-012: 面板挂 qm-actions 行容器（demo v5 参照系）；ref 供外部点击
    // 关闭判定。width 248px（内容 240+padding 8）+ maxWidth 视口-44px，不溢出。
    ref: hdrTplPanelRef,
    role: "dialog", "aria-label": "选择模板", className: "qm-hdr-pop",
    style: { ...hdrPopPanel, padding: 4, width: "248px", maxWidth: "calc(100vw - 44px)" },
  },
    R.createElement("div", { style: hdrPopArrow }),
    TemplatePickList({
      R, templates, value: tplId,
      onSelect: (id: string) => { selectTemplate(id); setTplOpen(false); },
      onManage: () => { setTplOpen(false); setTplMgrOpen(true); },
    }));
  // US-004: 「跳过问卷」二次确认气泡——demo v5 形态。挂在 headerPopups
  // 容器内共享外部点击关闭；与 更多/上下文/模式/模板 互斥。原「跳过问卷」
  // 按钮的不可恢复警示语义保留在说明文案中；确定后走原 skipAll 逻辑。
  const hdrSkipConfirmPanel = R.createElement("div", {
    role: "dialog", "aria-label": "确认跳过问卷", className: "qm-hdr-pop",
    style: { ...hdrPopPanel, width: 260, padding: "12px 14px" },
  },
    R.createElement("div", { style: hdrPopArrow }),
    R.createElement("div", {
      style: { fontWeight: 600, fontSize: 13, marginBottom: 6 },
    }, "确定跳过整份问卷吗？"),
    R.createElement("div", {
      style: {
        fontSize: 12, lineHeight: 1.6,
        color: "var(--app-text-secondary, inherit)",
      },
    }, "跳过后本次问卷按「已跳过」结束，未答题目不再收集，不可恢复。"),
    R.createElement("div", {
      style: { display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 },
    },
      R.createElement("button", {
        type: "button", className: "qm-hdr-menu-item",
        style: {
          width: "auto", padding: "4px 12px", fontSize: 12, cursor: "pointer",
          border: "1px solid var(--app-border-strong, rgba(127,127,127,0.45))",
          borderRadius: 6, background: "transparent",
          color: "var(--app-text-secondary, inherit)",
        },
        onClick: () => setSkipConfirmOpen(false),
      }, "取消"),
      R.createElement("button", {
        type: "button", disabled: busy,
        style: {
          padding: "4px 12px", fontSize: 12, cursor: busy ? "default" : "pointer",
          border: "none", borderRadius: 6, opacity: busy ? 0.5 : 1,
          background: "#d92d20", color: "#fff", fontWeight: 500,
        },
        onClick: () => { setSkipConfirmOpen(false); skipAll(); },
      }, "确定")));
  // 两个 icon 微按钮 + 各自弹出层的容器：ref 供「点击外部关闭」判定。
  const headerPopups = R.createElement("div", {
    key: "qm-hdr-pop", ref: hdrPopRef,
    style: {
      position: "relative", display: "inline-flex",
      alignItems: "center", gap: 4, flex: "none",
    },
  },
    hdrIconBtn("更多操作", moreOpen, () => {
      setMoreOpen((v: boolean) => !v);
      setCtxOpen(false);
      setModeOpen(false);   // US-002: header 弹出层互斥
      setTplOpen(false);    // US-003: header 弹出层互斥
      setSkipConfirmOpen(false);   // US-004: header 弹出层互斥
      setReleaseConfirmOpen(false);   // US-010: 释放确认气泡并入互斥组
    }, moreLabelNode, { text: true }),
    hdrIconBtn("查看上下文", ctxOpen, () => {
      setCtxOpen((v: boolean) => !v);
      setMoreOpen(false);
      setModeOpen(false);   // US-002: header 弹出层互斥
      setTplOpen(false);    // US-003: header 弹出层互斥
      setSkipConfirmOpen(false);   // US-004: header 弹出层互斥
      setReleaseConfirmOpen(false);   // US-010: 释放确认气泡并入互斥组
    }, ctxIconNode),
    moreOpen ? hdrMoreMenu : null,
    // US-012: 上下文气泡与模板选择面板（宽面板）不再挂本触发器小容器，
    // 改挂 qm-actions 行容器直下（见 qm-actions children 末尾）——移动端
    // 防错位/溢出（demo v5 参照系）。更多菜单/跳过确认气泡仍挂本容器。
    skipConfirmOpen ? hdrSkipConfirmPanel : null);

  // Compact secondary button (footer has three of them side by side).
  const btnGhost: any = {
    ...btnBase, minWidth: 0, height: 32, padding: "0 14px", fontSize: 12,
    background: "transparent",
    border: "1.5px solid var(--app-border-strong, rgba(127,127,127,0.45))",
    color: "var(--app-text-secondary, inherit)", boxShadow: "none",
  };

  return R.createElement("div", { style: card, className: "qm-card", "data-qm-card": "true", "data-qm-card-id": callId },
    R.createElement("div", { style: header, className: "qm-header" },
      R.createElement("div", { style: titleRow },
        titleIconNode(R),
        R.createElement("span", { style: titleStyle, className: "qm-title" }, title),
        // 2026-11-26 子代理模式：来自子代理的问卷显示来源徽标（boss 定稿：增加）
        cardSource === "subagent"
          ? R.createElement("span", {
              key: "qm-subagent-source", className: "qm-subagent-badge",
              "data-qm-subagent-badge": "true",
              style: { marginLeft: 8, fontSize: 11, padding: "2px 7px",
                borderRadius: 6, background: "var(--app-accent-soft, rgba(255,127,22,.12))",
                color: "var(--app-accent, #ff7f16)", whiteSpace: "nowrap" },
            }, "来自子代理")
          : null),
      // Analysis controls, right of the progress counter: capsule model
      // picker + AI/manual switch + 「查看分析」bubble.
      R.createElement("div", {
        className: "qm-actions",
        // US-012: position:relative——宽弹出层（模式下拉/上下文气泡/模板选择）
        // 以本行容器为定位参照（top:30 right:0 对齐整行右缘，demo v5 参照系）。
        style: { position: "relative", display: "flex", alignItems: "center", gap: 8, flex: "none" },
      },
        // US-010: 释放阻塞  icon 移到 qm-actions 首位（ModelCapsule 之前），
        // 与「更多」⋮ 之间隔开整排控件，避免容器误触（boss 反馈 2）。
        // 出现条件不变（题级 slowActive / stuck 故障兜底）；点击走二次确认
        // → 基线 rescue（converge 收尾 + toast，语义与 334ad7b 逐字一致）。
        (slowActive || (stuck && !reqId))
          ? releaseLockBtn(rescue, "qm-release-lock")
          : null,
        ModelCapsule({
          R, providers, modelId: anModel, disabled: answered || busy,
          followActive,   // 服务端标记：此值来自「跟随当前对话模型」
          open: capOpen, onOpenChange: setCapOpen,
          tab: capTab, onTabChange: setCapTab,
          onChange: (id: string) => {
            applyPrefs({ modelId: id });
            // US-004: push the new model to THIS survey so the backend autopilot
            // drives the remaining un-analysed questions with it (override beats
            // the run-params snapshot).  Fire-and-forget: the capsule has already
            // switched visually, so a slow/failing round-trip must not block the
            // click — syncModelOverride toasts on failure.
            void syncModelOverride(id).then((synced) => {
              // A new model invalidates the recommendation ON SCREEN: it was
              // produced by a different model, so this question re-analyses with
              // the new one.  Only the current question is forgotten — already
              // analysed questions keep their bubbles (boss 裁定：其余保留,
              // 不重跑), and the AI effect below re-analyses the one on screen.
              // On sync failure the backend still analyses with the OLD model, so
              // we keep the current bubble too and avoid forking UI from backend.
              if (synced) {
                const qi = visStepRef.current;
                delete qResultsRef.current[qi];
                delete analysedRef.current[qi];
                if (visStepRef.current === qi) setAnResult(null);
                setAnNonce((n: number) => n + 1);
              }
            });
          },
        }),
        // US-003: 常驻「默认模板」胶囊已从 header 移除；模板选择收进「更多」
        // 菜单的「选择模板」弹层（TemplatePickList）。选择逻辑（selectTemplate）
        // 与管理入口（TemplateManager）原样保留，功能不丢失。
        ModeSwitch({
          R, mode: anMode, disabled: answered || busy,
          open: modeOpen,
          onOpenChange: (v: boolean) => {
            setModeOpen(v);
            // US-002: header 弹出层互斥——打开模式下拉时收起「更多/上下文」。
            // US-003: 模板选择弹层并入同一互斥组。
            // US-004: 跳过问卷确认气泡并入同一互斥组。
            if (v) { setMoreOpen(false); setCtxOpen(false); setTplOpen(false); setSkipConfirmOpen(false); setReleaseConfirmOpen(false); }
          },
          popRef: modePopRef,
          panelRef: modePanelRef,   // US-012: 面板独立锚点（面板挂 qm-actions 行容器）
          onChange: (m: AnMode) => {
            applyPrefs({ mode: m });
            if (m === "ai") {
              // Back to automatic analysis: re-analyse the question on screen
              // (the user may have switched away precisely to read the form).
              analysedRef.current = {};
            }
            // Both auto-driving modes ("ai" and "recommend") need a clean
            // driver state — a prior pass may have left questions marked
            // applied/done, which would stall the fill → advance loop.
            if (m === "ai" || m === "recommend") {
              appliedRef.current = {};
              doneRef.current = {};
              autoSubmitRef.current = false;
              setAnNonce((n: number) => n + 1);
            } else {
              // Taking over by hand must stop the model call still running (#3).
              stopAnalysis();
            }
          },
        }),
        AnalysisBubble({
          R, busy: anBusy, result: anResult, error: anError, mode: anMode,
          disabled: answered || busy,
          open: anOpen, onOpenChange: setAnOpen,
          popRef: anPopRef, panelRef: anPanelRef,   // US-013: 触发器/面板双 ref（外部点击关闭）
          onRun: () => { void runAnalysis("manual"); },
          onRerun: rerunAnalysis,
          onApply: applyAnalysis,
          onCancel: cancelAnalysis,
          // The bubble footer carries the two analysis options (the user asked
          // for the context switch to live "in the button").  Passed inside the
          // props object — a direct function call has no positional children.
          children: [
            R.createElement("label", {
              key: "ctx",
              style: { display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" },
              title: "分析时携带上一次决策与会话历史作为依据",
            },
              R.createElement("input", {
                type: "checkbox", checked: anCtx,
                onChange: (e: any) => applyPrefs({ withContext: !!e.target.checked }),
              }), "携带上下文"),
            R.createElement("label", {
              key: "par",
              style: { display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" },
              title: "多题分析时并发执行（更快）或逐个串行执行（更稳）",
            },
              R.createElement("input", {
                type: "checkbox", checked: anParallel,
                onChange: (e: any) => applyPrefs({ parallel: !!e.target.checked }),
              }), "并行分析"),
          ],
        }),
        // #4 takeover latch — only in AI mode, never on a finished card.
        (anMode === "ai" || anMode === "recommend") && !answered
          ? R.createElement("button", {
              type: "button", key: "qm-auto", disabled: busy,
              onClick: toggleAutoPause,
              style: {
                ...btnGhost, height: 24, padding: "0 10px", fontSize: 12,
                flex: "none",
                ...(autoPaused
                  ? { borderColor: "var(--app-accent, #ff7f16)",
                      color: "var(--app-accent-text, var(--app-accent, #ff7f16))" }
                  : null),
              },
              title: autoPaused
                ? "恢复自动答题"
                : "暂停自动答题，交给你手动作答",
            }, autoPaused
              ? ["继续 ", svgIcon(R, "play", "currentColor", 12)]
              : ["停止 ", svgIcon(R, "pause", "currentColor", 12)])
          : null,
        // US-001: 「更多」(⋮) 与「查看上下文」(ⓘ) 两个 icon 微按钮 + 弹出层，
        // 纯增量插在现有控件之后、进度 pill 之前（demo v5 形态）。
        headerPopups,
        // US-012: 宽弹出层（上下文气泡/模板选择面板）上移到 qm-actions 行容器
        // 直下——移动端 qm-actions 换行后触发器小容器横向位置不定，挂行容器
        // right:0 对齐整行右缘（≈卡片右缘），修复错位/溢出/被裁（demo v5 口径）。
        // 模式下拉面板由 ModeSwitch 返回数组同步上移；互斥与外部点击关闭逻辑不变。
        ctxOpen ? hdrCtxBubble : null,
        tplOpen ? hdrTplPanel : null,
        // #1 the progress counter now lives in the SAME flex row, so it can no
        // longer crowd the controls; #2 the permanent completion chip is gone
        // (replaced by the one-shot toast in runAnalysis).
        R.createElement("span", { style: pill, key: "qm-step" }, stepLabel))),

    R.createElement("div", { style: content }, body),

    // 阶段 1（2026-11-07）：删除「只读视图」横幅。
    //
    // 它属于旧的前端互斥方案（租约）：抢不到租约的标签页被降级成只读。
    // 现在后端是唯一真值、两个标签页都渲染同一份 state、操作由后端幂等裁决，
    // 所以「只读」这个中间态不存在了 —— 留着它反而会让用户以为不能操作。

    // Template library manager (REQ-003/005): a global overlay panel.  Rendered
    // from the card so its open/draft state lives in the parent (hook-free).
    TemplateManager({
      R, open: tplMgrOpen, templates, value: tplId, edit: tplEdit,
      onEditChange: setTplEdit,
      onClose: () => { setTplMgrOpen(false); setTplEdit(null); },
      onSelect: (id: string) => selectTemplate(id),
      onSave: onSaveTemplate,
      onDelete: onDeleteTemplate,
    }),

    // ── escape hatch: a survey blocks the whole chat while it is open ──
    // Shown after STUCK_AFTER_MS regardless of whether the card is healthy:
    // as long as the agent is parked, every new message in this chat answers
    // 409, so the user must always have a way out.
    // 2026-10-22 七次裁定（用户原话：「逻辑与我要求的不对，因为 30 秒是问卷的
    // 总体计时，时间过短，提示频繁，所以我要求将其改成题级，都按 60 秒计算，
    // 切换题目重置，这样不会造成频繁提示给用户心理暗示，造成心理负担」）。
    //
    // 因此：**整卷 30s 计时不再产生任何提示**。原先 `stuck`（30s 总计时）直接
    // 触发横幅，等于每张卡必然在 30 秒时冒出一条警告，正是用户说的"频繁提示 /
    // 心理负担"。现在横幅只由 **本题满 60s** 驱动，且切题即归零。
    //
    // `stuck` 只在**真异常**时兜底：`stuck && !reqId` 表示 30 秒都拿不到本次
    // 问卷的会话句柄（后端不可达 / 无会话），此时「其他意见」页也可能没有题级
    // 计时可依赖，必须保留唯一逃生口——这不是计时提示，而是故障提示。
    //
    // 秒数仍全部去掉（六次裁定 q2）：原横幅每次渲染用 Date.now() 现算，重挂会跳数。
    (slowActive || (stuck && !reqId)) && !answered
      ? R.createElement("div", {
          className: "qm-block-banner",
          "data-qm-slow": slowFired ? callId : undefined,
          style: {
            display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
            margin: "0 0 12px", padding: "10px 12px", borderRadius: 8,
            background: "var(--app-warning-soft, rgba(250,173,20,0.12))",
            border: "1px solid var(--app-warning-border, rgba(250,173,20,0.45))",
            fontSize: 12, lineHeight: 1.5,
            color: "var(--app-text-secondary, inherit)",
          },
        },
          R.createElement("span", { style: { flex: 1, minWidth: 180 } },
            // 秒数整体去掉（q2）：「一段时间」不随渲染变化，故重挂不会跳数。
            // 判据必须带 `slowStep === visStep`：setSlowFired(false) 由切题后的
            // effect 执行，而 effect 晚于渲染，只看 slowFired 会让切题第一帧仍按
            // 上一题的超时文案渲染（[AS10] 抓的就是这一帧）。统一收敛到 slowActive。
            // 两个分支各自成立：slowActive=本题满 60s；否则走到这里只可能是
            // `stuck && !reqId`（真故障兜底），此时说"拿不到会话句柄"才准确。
            // 阈值必须来自生效配置：这里原先把 60 写死在文案里，
            // 用户把「题级计时提示」改成 5 秒后，提示仍说「已超过 60s」
            // ——文案与真实判据不符，等于对用户说谎。
            (slowActive
              ? ("本题已超过 " + slowSecShown + "s，可直接跳过或继续作答，")
              : "无法取得本次问卷的会话句柄，")
            + "阻塞期间发新消息会报「A task is already running」；"
            // US-005: 释放动作收口到 header 右上角  icon（releaseLockBtn），
            // 横幅只保留文字引导，不再内嵌释放按钮。
            + "若你不想继续作答，点右上角释放阻塞图标。"))
      : null,

    // Persistent gate-rejection banner (red).  Doubles as proof-of-bundle:
    // the BUNDLE_TAG it prints can only come from a build that actually
    // contains the strict gate — so if a「没被拦」report shows no such line,
    // the browser is running a stale pre-gate bundle, not a logic bug.
    gateBlocked && !answered
      ? R.createElement("div", {
          style: {
            margin: "0 0 10px", padding: "10px 12px", borderRadius: 8,
            background: "rgba(217,45,32,0.10)",
            border: "1.5px solid rgba(217,45,32,0.55)",
            fontSize: 12.5, lineHeight: 1.55, color: "#d92d20",
            fontWeight: 500,
          },
          className: "qm-gate-block",
          "data-qm-gate": "true",
          // Forensic bundle tag — invisible to the user, still queryable so a
          // "the gate didn't fire" report can be told apart from a stale bundle.
          "data-qm-bundle": BUNDLE_TAG,
        }, gateBlocked)
      : null,

    R.createElement("div", { style: actions, className: "qm-footer" },
      R.createElement("button", {
        type: "button", disabled: visStep === 0 || busy,
        style: { ...btnGhost, marginRight: "auto", opacity: visStep === 0 ? 0.5 : 1 },
        onClick: () => setVisStep((s: number) => s - 1),
      }, "上一步"),
      // US-004: 底部操作行只保留导航/提交语义按钮。跳过类动作（跳过本题 /
      // 跳过并提交 / 跳过问卷）是破坏性或替代性动作，已全部收进 header 的
      // 「更多」菜单（与「提交」在空间上分离，防提交误触，PRD 需求 F）；
      // 「跳过问卷」在菜单中需经二次确认气泡才执行，逻辑（skipCurrent /
      // submit(allowEmpty) / skipAll）与原按钮完全一致，仅触发入口变化。
      R.createElement("button", {
        type: "button", disabled: busy, style: btnPrimary,
        onClick: goNext,
      }, isOtherPage ? "提交" : "下一步")),
    // US-010:  二次确认气泡统一挂卡片根（四处  共用一个气泡实例）。
    releaseConfirmNode);
}

// ══════════════════════════════════════════════════════════════════
// Settings button + centered modal (2026-11-04, shell only)
//
// Implementation mirrors prompt-forge, which has run stably for months:
//   • the toolbar button is handed to the host as a REACT ELEMENT
//     (`addPrefix(pid, React.createElement(Btn))`) so the HOST owns rendering;
//   • the modal lives in its own detached container appended to <body> and is
//     rendered with `host.ReactDOM.render`, i.e. OUTSIDE the host's React tree.
//
// Why this matters (2026-11-04 incident): the previous attempt passed a
// hand-made DOM node to `addPrefix` and then called `ReactDOM.render` on a
// node sitting INSIDE the host's tree — that conflicts with the host renderer
// and blew up the whole page. Never render into a host-owned node.
//
// Scope: shell only. No setting is read, written or persisted.
// ══════════════════════════════════════════════════════════════════
const SETTINGS_ORDER = 12;   // prompt-forge=10, todo-panel=11

/** 设置面板「打开」的递增序号：只让最近一次打开的异步回调落地。 */
let _settingsOpenSeq = 0;

const settingsState: {
  visible: boolean; tab: string; scope: string;
  /** 右上角作用域选择器的选中值（用户裁定 2026-11-12：手动选择，不自动识别）。
   *  初始值在 openSettingsPanel 按 has_session 给定；此后只有点选择器才变。 */
  scopeChoice: string;
  /** Scope the user last picked on a tab that actually offers session items.
   *  Restored when returning from a global-only tab, so switching to 显示 and
   *  back does not silently drop the user's "current session" choice. */
  lastScope: string;
  sessData: { items: any[]; count: number; ok: boolean } | null;
  /** Live config snapshot pulled from /effective-config. */
  cfg: EffectiveConfig | null;
  cfgError: string;
  /** Chat the panel was opened for.  Locked for the panel's whole lifetime so
   *  switching conversations mid-edit cannot silently retarget a save. */
  chatId: string;
  sessionId: string;
  agentId: string;
  /** Unsaved edits, keyed by schema key.  Present key = dirty. */
  draft: Record<string, any>;
  saving: boolean;
  saveMsg: string;
  modelOptions: string[];
  templateOptions: string[];
  providerGroups: ProviderGroup[];
  /** Full template records for the 提示词 tab (the id list is not enough to
   *  render names / system prompts / built-in flags). */
  templates: any[];
  /** Open editor: null = closed; {id:"", ...} = 新建; {id:"x", ...} = 编辑. */
  tplEdit: { id: string; name: string; system_prompt: string; user_prompt: string } | null;
  tplBusy: boolean;
  /** 纯全局值（GET /prefs），供「全局默认」页渲染。
   *
   *  为什么要单独存一份：`cfgValue()` 读的是 `/effective-config`——那是
   *  「全局 + 会话覆盖」合并后的值。全局页拿它渲染，就会把本会话的覆盖值
   *  显示成全局值，看起来像"改会话把全局也改了"。用户裁定（2026-11-04）：
   *  会话用 uuid 标注，不属于该 id 的适用全局，**严格数据隔离，避免读写污染**。
   */
  globalCfg: Record<string, any>;
  /** 打开面板那一刻，各键在本会话覆盖里的最后写入时间（`__keyts__`）。
   *
   *  2026-11-13（用户需求 2）：保存时把它作为 `seen` 发给后端，后端比对
   *  「这个键在我看过之后是否被别处改过」。有它才能区分「我覆盖了别人的
   *  改动」和「我自己刚改的」，前者才需要提示。
   */
  keyTs: Record<string, number>;
  /** 保存后后端回报的「被其它位置修改过」的键（不阻断保存，只标注）。 */
  conflictNote: string;
  /** 通知频道状态（GET /notify/channels）。
   *
   *  2026-11-14 用户裁定：频道可用性由后端判定（enabled + 凭据 + 有真实会话
   *  三者都要满足），前端只负责渲染与置灰 —— 不在前端重算这套规则，
   *  否则「面板说可用、发出去失败」两边判断不一致。 */
  notifyChannels: any[];
  notifyCurrent: string;
  /** 双场景当前值（2026-11-19）：后端 /notify/channels 返回 pc_current/bg_current。 */
  pcCurrent: string;
  bgCurrent: string;
  /** 测试发送进行中的频道 key（空 = 无）。 */
  notifyTesting: string;
  /** 各频道「本次会话内刚测完」的即时文案（失败原因必须立即可见）。 */
  notifyMsg: Record<string, string>;
  /** 各频道测试历史（来自后端落盘的 notify_test_log.json）。
   *
   *  2026-11-14 用户报缺陷：结果只存内存 → 刷新即丢、切频道看不到。
   *  改为以后端为准，这里只做渲染缓存。 */
  notifyLog: Record<string, any[]>;
  /** 挂起清理页签（2026-11-15 新增）。
   *
   *  只存「渲染所需」，判断全在后端：哪些算挂起、能不能终止、时长多少，
   *  都由 `GET /stale-surveys` 决定。前端不再重算一套阈值，否则两边口径
   *  会分叉（与 notifyChannels 同一处理原则）。
   */
  stale: {
    rows: any[];
    scanned: boolean;
    busy: boolean;
    msg: string;
    msgKind: string;
    /** 当前页码（从 0 起）。
     *
     *  ★ 用户需求 2026-11-15：结果可能很多（实测曾一次扫出多条孤儿记录，
     *    长期运行的机器只增不减），一次铺满会让弹窗被撑长、渲染变慢；
     *    按 5 条/页切分，既稳又便于逐个核对。
     *  ★ 页码必须存在 state 里而不是组件局部变量：本面板是无 hooks 的
     *    「模块状态 + 整树重绘」写法，任何局部变量都会在重绘后归零。
     */
    page: number;
    /** 后端返回的两组（P1-b，2026-11-15）。`rows` 仍保留为两组拼接，
     *  兼容既有分页渲染；分组只影响「全部释放」的作用域与警示位置。 */
    exceeded: any[];
    within: any[];
    /** 性质二分（2026-11-18 boss 裁定）：后端按 has_live_future 切好的两组。
     *  blocking = 正在阻塞会话（agent 真在等作答）；residual = 已结束但状态
     *  未收尾（孤儿/无句柄/已 done）。分类判据唯一在后端，前端不重算。 */
    blocking: any[];
    residual: any[];
    /** 残留区独立页码（两分区各自分页，互不干扰）。 */
    resPage: number;
    /** 刚完成「复制会话 ID」的行（tool_call_id），用于 1.6s 内的反馈文案。 */
    copied: string;
    /** 生效阈值（秒）。0 = 自动释放已关闭。
     *  ★ 必须是 `number | null`：null 表示**尚未取到**，与 0（已关闭）
     *    语义完全不同。若把 null 也渲染成 0，用户会看到"自动释放已关闭"
     *    的假象（历史事故同族：首帧 effCfg 缺失 → 回落旧值 → 显示与事实不符）。 */
    threshold: number | null;
    /** 阈值切换中（防连点导致两次保存互相覆盖）。 */
    thrBusy: boolean;
  };
  /** ── 策略库（US-024，2026-11-23）────────────────────────────────
   *
   *  三个库的数据由 `/effective-config` 的 `libraries` 字段一起下发，
   *  但**写操作走各自的 CRUD 端点**（/param-sets、/notify-profiles、
   *  /schedules），写完重新拉一次 libraries 而不是本地推测：
   *  后端会做引用校验、id 生成、重复 id 去重，前端复制这些规则必然漂移。
   *
   *  `activeId` 是后端算好的「此刻命中的策略 id」，前端直接高亮，
   *  不自己再算一遍时段匹配（两处各算一份 = 迟早不一致）。
   */
  libs: {
    paramSets: any[];
    notifyProfiles: any[];
    schedules: any[];
    /** 当前命中的策略 id（null = 未命中 → 用基础配置） */
    activeId: string | null;
    /** 暂停中的策略 {id: {until(epoch秒), remain(剩余秒)}}（2026-11-30） */
    pauses: Record<string, { until: number; remain: number }>;
    /** 库操作进行中（防连点） */
    busy: boolean;
    /** 库操作结果提示（引用冲突等必须让用户看到原因） */
    msg: string;
    msgKind: string;
  };
  /** 运行参数页签的内嵌分类（默认参数 / 问卷参数组 / ...） */
  runSub: string;
  /** 正在编辑的策略 id（"" = 无；"__new__" = 新建中） */
  schedEdit: string;
  /** 策略编辑态的草稿（与 draft 分开：draft 是 prefs 的键值草稿，
   *  策略是库条目，生命周期与保存语义都不同，混在一起会互相污染）。 */
  schedDraft: {
    id: string; name: string; start: string; end: string;
    param_set_id: string; notify_profile_id: string;
  } | null;
  /** 删除二次确认（2026-11-24 boss 需求 1）：非空 = 面板内展示确认气泡，
   *  点「确定」才真正执行删除。kind：ts=时间策略 / ps=参数组 / np=通知配置 /
   *  tpl=提示词模板。避免误删（✕ 按钮很小、卡片密集，极易点错）。 */
  delConfirm: { kind: string; id: string; name: string } | null;
  /** 配置备份/恢复（2026-11-25）：备份列表 + 操作反馈 + 恢复确认目标 */
  cfgBackup: {
    items: any[]; dataDir: string; busy: boolean; msg: string; msgKind: string;
    confirmName: string; loaded: boolean; confirmKind: string;
  };
} = {
  visible: false, tab: "answer", scope: "global", lastScope: "global", scopeChoice: "default",
  sessData: null, cfg: null, cfgError: "", chatId: "",
  sessionId: "", agentId: "", draft: {}, saving: false, saveMsg: "",
  modelOptions: [], templateOptions: [], providerGroups: [],
  templates: [], tplEdit: null, tplBusy: false,
  globalCfg: {},
  keyTs: {},
  conflictNote: "",
  notifyChannels: [], notifyCurrent: "off", pcCurrent: "off", bgCurrent: "off", notifyTesting: "", notifyMsg: {},
  notifyLog: {},
  stale: { rows: [], scanned: false, busy: false, msg: "", msgKind: "info", page: 0,
           exceeded: [], within: [], threshold: null, thrBusy: false,
           blocking: [], residual: [], resPage: 0, copied: "" },
  libs: { paramSets: [], notifyProfiles: [], schedules: [], activeId: null,
          pauses: {} as Record<string, { until: number; remain: number }>,
          busy: false, msg: "", msgKind: "info" },
  runSub: "default",
  schedEdit: "",
  schedDraft: null,
  delConfirm: null,
  cfgBackup: { items: [], dataDir: "", busy: false, msg: "", msgKind: "info",
    confirmName: "", loaded: false, confirmKind: "" },
};
let settingsPanelRoot: any = null;

// ══════════════════════════════════════════════════════════════════════
// 策略库 API（US-024，2026-11-23）
// ══════════════════════════════════════════════════════════════════════
//
// 三个库（参数组 / 通知配置 / 时间策略）的读写。
//
// 设计要点：
//   · **写操作一律以后端返回为准**：写完重新拉 libraries，不在前端本地
//     追加/删除条目。后端负责 id 生成、引用校验、重复去重，前端复制这套
//     规则必然与后端漂移（历史教训：两处各算一份 → 显示与事实不符）。
//   · **失败必须把原因露出来**：引用冲突（409）时后端会在 detail 里说明
//     "被哪几条策略引用"，这条信息对用户是唯一可行动的线索，绝不吞掉。
//   · 所有函数返回 boolean，调用方据此决定是否重绘。

/** 统一处理库请求的响应：成功返回 body，失败把 detail 写进 libs.msg。 */
async function libRequest(
  path: string, init?: { method?: string; body?: any },
): Promise<any | null> {
  try {
    const opts: any = {
      method: (init && init.method) || "GET",
      headers: authHeaders(),
    };
    if (init && init.body !== undefined) {
      opts.body = JSON.stringify(init.body);
    }
    const resp = await fetch(apiUrl(path), opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      // FastAPI 的 HTTPException 把说明放在 detail；取不到就退回状态码，
      // 但绝不编造一句"操作失败"糊过去 —— 用户需要知道为什么。
      const detail = (data && (data.detail || data.message)) || ("HTTP " + resp.status);
      settingsState.libs.msg = String(detail);
      settingsState.libs.msgKind = "error";
      settingsRenderPanel();
      return null;
    }
    settingsState.libs.msg = "";
    settingsState.libs.msgKind = "info";
    return data;
  } catch (e: any) {
    settingsState.libs.msg = "请求失败：" + (e && e.message ? e.message : String(e));
    settingsState.libs.msgKind = "error";
    settingsRenderPanel();
    return null;
  }
}

/** 库条目名称必填校验（boss 2026-11-28：避免漏填名称被静默兜底成「未命名xxx」）。
 *  空名时把错误写到**草稿对象**的 nameErr 上（输入框旁内联显示，而非顶部通知栏），
 *  重绘后用户当场看到「名称不能为空」；用户输入任意字符即清除。返回 trim 后的名称。
 */
function requireLibName(draft: any, label: string): string | null {
  const name = String((draft && draft.name) || "").trim();
  if (!name) {
    if (draft) draft.nameErr = "请填写" + label + "名称";
    settingsRenderPanel();
    return null;
  }
  if (draft) draft.nameErr = "";
  return name;
}

/** 只拉策略库三件套（写操作后刷新用）。
 *
 *  为什么不复用 loadEffectiveConfigIntoSettings：那会把整份 config 重拉一遍， *  连带重置 draft 之外的一堆状态（keyTs/conflictNote 等），而这里只想刷新
 *  库列表。窄口径刷新不会误伤编辑中的草稿。
 */
// 备份页瞬时提示：2026-11-25 boss 反馈「备份已创建…一直不消失，关 UI 也没用」。
// 根因是提示写在模块级 cfgBackup.msg 里、是面板常驻行，没有任何清除路径。
// 统一走这个 setter：写值 + 6 秒后自动清；关闭面板时也清（见 onClose）。
let cfgBackupMsgTimer: any = null;
function cfgBackupSetMsg(msg: string, kind: string): void {
  const B = settingsState.cfgBackup;
  B.msg = msg; B.msgKind = kind;
  if (cfgBackupMsgTimer) { clearTimeout(cfgBackupMsgTimer); cfgBackupMsgTimer = null; }
  if (msg) {
    cfgBackupMsgTimer = setTimeout(() => {
      if (settingsState.cfgBackup.msg === msg) {
        settingsState.cfgBackup.msg = "";
        settingsRenderPanel();
      }
      cfgBackupMsgTimer = null;
    }, 6000);
  }
}

// ═══════════════════ 配置备份 / 恢复（2026-11-25）═══════════════════
async function cfgBackupRequest(
  path: string, method: string, body?: any,
): Promise<any | null> {
  const B = settingsState.cfgBackup;
  // 不在请求函数内同步 render —— 无论是渲染期还是事件期，render 只由
  // 调用方在数据落地后触发一次，避免任何递归渲染路径。
  B.busy = true;
  try {
    const opts: any = { method, headers: authHeaders() };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const resp = await fetch(apiUrl("/question-modal/config" + path), opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || (data && data.ok === false)) {
      cfgBackupSetMsg(String((data && (data.error || data.detail)) || ("HTTP " + resp.status)), "error");
      return null;
    }
    // 刷新列表不碰消息：成功提示由调用方在刷新完成后设置，
    // 若这里清空会把「备份已创建」立刻抹掉（boss 实测反馈）。
    return data;
  } catch (e: any) {
    cfgBackupSetMsg("请求失败：" + (e && e.message ? e.message : String(e)), "error");
    return null;
  //  2026-11-25 浏览器死机根因：请求函数内**同步**调用 settingsRenderPanel()
  // （=同步 ReactDOM.render）。备份页在渲染期触发 cfgBackupRefresh()，而这里
  // 同步重渲染 → 备份页再次渲染 → 再次触发刷新 → 无限递归，主线程卡死。
  // 修法：请求函数一律**不**自己重渲染；由调用方在数据落地后单独触发一次，
  // 且渲染期的自动加载走 setTimeout 脱离当前渲染调用栈。
  } finally {
    B.busy = false;
    // 不再在这里 settingsRenderPanel() —— 交给调用方/定时器。
  }
}

async function cfgBackupRefresh(force?: boolean): Promise<void> {
  // 防重入：已加载过或正在加载就跳过，避免渲染期重复触发。
  if ((!force && settingsState.cfgBackup.loaded) || settingsState.cfgBackup.busy) return;
  settingsState.cfgBackup.busy = true;
  try {
    const resp = await fetch(apiUrl("/question-modal/config/backups"), {
      method: "GET", headers: authHeaders(),
    });
    const d = await resp.json().catch(() => ({}));
    if (resp.ok) {
      settingsState.cfgBackup.items = d.items || [];
      settingsState.cfgBackup.dataDir = d.data_dir || "";
      settingsState.cfgBackup.loaded = true;
    } else {
      cfgBackupSetMsg(String(d.detail || ("HTTP " + resp.status)), "error");
      settingsState.cfgBackup.loaded = true;   // 失败也标记，避免无限重试卡死
    }
  } catch (e: any) {
    cfgBackupSetMsg("加载备份列表失败：" + (e && e.message ? e.message : String(e)), "error");
    settingsState.cfgBackup.loaded = true;
  } finally {
    settingsState.cfgBackup.busy = false;
    // 数据已落地，此刻重渲染一次是安全的：loaded=true 使渲染期不再触发刷新。
    settingsRenderPanel();
  }
}

/** 备份恢复子页 UI。恢复 / 删除都是破坏性操作：先弹二次确认再执行。 */
function cfgBackupBody(R: any): any[] {
  const B = settingsState.cfgBackup;
  const kids: any[] = [];
  // 存储位置提示压到一行（boss 反馈过长）——标题 + 单行路径说明，
  // 过长省略但 title 保留全文，鼠标可看完整路径。
  const dirText = "配置保存在插件安装目录之外：" + (B.dataDir || "读取中…")
    + "。商店更新插件不会清除这里的配置。";
  kids.push(R.createElement("div", {
    key: "note", className: "qm-set-baknote", "data-qm-backup-note": "1",
    title: dirText,
  }, [
    R.createElement("span", { key: "t", className: "qm-set-baknotetitle" },
      "配置存储位置"),
    R.createElement("span", { key: "d", className: "qm-set-baknotedesc" }, dirText),
  ]));

  // 备份列表：复刻时间策略卡的 ts-list / ts-card 结构与样式。
  if (!B.items.length) {
    kids.push(R.createElement("div", {
      key: "empty", className: "qm-set-tsempty", "data-qm-backup-empty": "1",
    }, [R.createElement("b", { key: "b" }, "还没有备份"),
        "点下方「＋ 立即备份」创建第一份，配置可随时从这里恢复。"]));
  } else {
    kids.push(R.createElement("div", { key: "list", className: "qm-set-tslist",
      "data-qm-backup-list": "1" }, B.items.map((it: any, idx: number) => {
      const nm = String(it.name || "");
      return R.createElement("div", {
        key: nm, className: "qm-set-tscard", "data-qm-backup-item": nm,
      }, [
        R.createElement("div", { className: "qm-set-tstop", key: "top" }, [
          R.createElement("span", { key: "i", className: "qm-set-tsidx" }, String(idx + 1)),
          R.createElement("span", { key: "n", className: "qm-set-tsname",
            title: it.label || nm }, (it.label || nm)),
          R.createElement("span", { key: "s", className: "qm-set-tssp" }),
          R.createElement("div", { key: "a", className: "qm-set-tsacts" }, [
            R.createElement("button", {
              key: "r", type: "button", className: "qm-set-tsbtn",
              "data-qm-backup-restore": nm, disabled: B.busy,
              title: "从这份备份恢复配置",
              onClick: () => { B.confirmName = nm; B.confirmKind = "restore";
                settingsRenderPanel(); },
            }, ["恢复 ", svgIcon(R, "restore", "currentColor", 12)]),
            R.createElement("button", {
              key: "d", type: "button", className: "qm-set-tsbtn qm-set-tsdel",
              "data-qm-backup-del": nm, disabled: B.busy,
              title: "删除这份备份",
              onClick: () => { B.confirmName = nm; B.confirmKind = "delete";
                settingsRenderPanel(); },
            }, "✕"),
          ]),
        ]),
        R.createElement("div", { className: "qm-set-bakmeta", key: "m" },
          String(it.created_at || "") + " · " + (it.files || []).length
          + " 个配置文件 · " + nm),
        // 二次确认行（确认/取消），仅在点过恢复或删除后出现
        B.confirmName === nm
          ? R.createElement("div", { className: "qm-set-tsfoot", key: "cf" }, [
              R.createElement("span", { key: "q", className: "note" },
                B.confirmKind === "delete"
                  ? "确定删除这份备份？删除后不可恢复。"
                  : "确定恢复？当前配置会先自动备份。"),
              R.createElement("button", {
                key: "y", type: "button", className: "qm-set-btn qm-set-dcok",
                "data-qm-backup-confirm": nm, disabled: B.busy,
                onClick: () => { void (async () => {
                  const isDel = B.confirmKind === "delete";
                  const d = await cfgBackupRequest(
                    isDel ? "/backup" : "/restore",
                    isDel ? "DELETE" : "POST",
                    { name: nm });
                  if (d) { cfgBackupSetMsg(isDel ? ("已删除备份：" + nm)
                      : ("已恢复 " + (d.restored || []).length + " 个配置文件"), "ok"); }
                  B.confirmName = ""; B.confirmKind = "";
                  await cfgBackupRefresh(true);
                })(); },
              }, B.confirmKind === "delete" ? "确认删除" : "确认恢复"),
              R.createElement("button", {
                key: "c", type: "button", className: "qm-set-btn",
                onClick: () => { B.confirmName = ""; B.confirmKind = "";
                  settingsRenderPanel(); },
              }, "取消"),
            ])
          : null,
      ]);
    })));
  }

  // 三个操作按钮移到列表底部，样式复用时间策略的虚线新建按钮（省空间）
  kids.push(R.createElement("div", { key: "acts", className: "qm-set-bakacts" }, [
    R.createElement("button", {
      key: "bak", type: "button", className: "qm-set-btn qm-set-btnnew",
      "data-qm-backup-create": "1", disabled: B.busy,
      onClick: () => { void (async () => {
        const label = "手动备份 " + new Date().toLocaleString();
        const d = await cfgBackupRequest("/backup", "POST", { label });
        if (d) { cfgBackupSetMsg("备份已创建：" + d.name, "ok"); }
        await cfgBackupRefresh(true);
      })(); },
    }, "＋ 立即备份"),
    R.createElement("button", {
      key: "exp", type: "button", className: "qm-set-btn",
      "data-qm-backup-export": "1", disabled: B.busy,
      onClick: () => { void (async () => {
        const d = await cfgBackupRequest("/export", "GET");
        if (!d) return;
        const blob = new Blob([JSON.stringify(d.payload, null, 2)],
          { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "question-modal-config-"
          + new Date().toISOString().slice(0, 10) + ".json";
        a.click();
        try { URL.revokeObjectURL(a.href); } catch (_) { /* ignore */ }
        cfgBackupSetMsg("配置已导出到本地文件", "ok");
        settingsRenderPanel();
      })(); },
    }, "导出到文件"),
    R.createElement("label", {
      key: "implabel", className: "qm-set-btn",
      style: { display: "inline-block" },
    }, [
      "从文件导入",
      R.createElement("input", {
        key: "imp", type: "file", accept: ".json,application/json",
        "data-qm-backup-import": "1", disabled: B.busy,
        style: { display: "none" },
        onChange: (e: any) => { void (async () => {
          const f = e && e.target && e.target.files && e.target.files[0];
          if (!f) return;
          let payload: any;
          try { payload = JSON.parse(await f.text()); }
          catch (_) { cfgBackupSetMsg("文件不是合法 JSON", "error");
            settingsRenderPanel(); return; }
          const d = await cfgBackupRequest("/import", "POST", { payload });
          if (d) { cfgBackupSetMsg("导入成功，已恢复 " + (d.restored || []).length
              + " 个配置文件", "ok"); }
          await cfgBackupRefresh(true);
        })(); },
      }),
    ]),
  ]));

  if (B.msg) {
    kids.push(R.createElement("div", {
      key: "msg", className: "qm-set-saveMsg"
        + (B.msgKind === "error" ? " qm-set-saveMsgErr" : ""),
      "data-qm-backup-msg": "1",
    }, B.msg));
  }
  return kids;
}

async function loadLibraries(): Promise<boolean> {
  const d = await libRequest("/question-modal/libs");
  if (!d) return false;
  const lib = d.libraries || d;
  settingsState.libs.paramSets = Array.isArray(lib.param_sets) ? lib.param_sets : [];
  settingsState.libs.notifyProfiles = Array.isArray(lib.notify_profiles) ? lib.notify_profiles : [];
  settingsState.libs.schedules = Array.isArray(lib.schedules) ? lib.schedules : [];
  if (d.active_id !== undefined) {
    settingsState.libs.activeId = d.active_id || null;
  } else if (d.schedule !== undefined) {
    settingsState.libs.activeId = (d.schedule && d.schedule.id) || null;
  }
  // 暂停状态（2026-11-30）：{id: {until, remain}}，用于卡片「暂停中」+倒计时
  settingsState.libs.pauses = (d.pauses && typeof d.pauses === "object") ? d.pauses : {};
  settingsRenderPanel();
  return true;
}

// ── 问卷参数组 ───────────────────────────────────────────────────────

async function saveParamSet(item: {
  id?: string; name: string; params: Record<string, any>;
}): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const d = await libRequest("/question-modal/param-sets",
    { method: "POST", body: item });
  settingsState.libs.busy = false;
  if (!d) return false;
  await loadLibraries();
  return true;
}

async function deleteParamSet(id: string, force?: boolean): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const q = "?id=" + encodeURIComponent(id) + (force ? "&force=true" : "");
  const d = await libRequest("/question-modal/param-sets" + q, { method: "DELETE" });
  settingsState.libs.busy = false;
  if (!d) return false;
  settingsState.libs.msg = d.cleared_in && d.cleared_in.length
    ? ("已删除，同时清空了 " + d.cleared_in.length + " 条策略对该参数组的引用")
    : "";
  await loadLibraries();
  return true;
}

// ── 通知配置 ─────────────────────────────────────────────────────────

async function saveNotifyProfile(item: {
  id?: string; name: string; channels: Record<string, string>;
}): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const d = await libRequest("/question-modal/notify-profiles",
    { method: "POST", body: item });
  settingsState.libs.busy = false;
  if (!d) return false;
  await loadLibraries();
  return true;
}

async function deleteNotifyProfile(id: string, force?: boolean): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const q = "?id=" + encodeURIComponent(id) + (force ? "&force=true" : "");
  const d = await libRequest("/question-modal/notify-profiles" + q, { method: "DELETE" });
  settingsState.libs.busy = false;
  if (!d) return false;
  settingsState.libs.msg = d.cleared_in && d.cleared_in.length
    ? ("已删除，同时清空了 " + d.cleared_in.length + " 条策略对该通知配置的引用")
    : "";
  await loadLibraries();
  return true;
}

// ── 时间策略 ─────────────────────────────────────────────────────────

async function saveSchedule(item: {
  id?: string; name: string; start: string; end: string;
  param_set_id: string; notify_profile_id: string;
}): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const d = await libRequest("/question-modal/schedules",
    { method: "POST", body: item });
  settingsState.libs.busy = false;
  if (!d) return false;
  // 保存成功后退出编辑态：留在编辑态会让用户以为没保存上。
  settingsState.schedEdit = "";
  settingsState.schedDraft = null;
  await loadLibraries();
  return true;
}

async function deleteSchedule(id: string): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const d = await libRequest(
    "/question-modal/schedules?id=" + encodeURIComponent(id), { method: "DELETE" });
  settingsState.libs.busy = false;
  if (!d) return false;
  await loadLibraries();
  return true;
}

/** 暂停/恢复一条时间策略（2026-11-30）。
 *  pause 时读行为参数 schedule_pause_min（5/10/30/60/120 分钟）随请求发给后端；
 *  resume 时后端删除暂停条目。两种都重新拉 libraries 刷新徽标与 activeId。 */
async function toggleSchedulePause(id: string, paused: boolean): Promise<boolean> {
  settingsState.libs.busy = true;
  settingsRenderPanel();
  const minutes = Number(cfgValue("schedule_pause_min", 5, "global")) || 5;
  const d = await libRequest("/question-modal/schedules/pause", {
    method: "POST",
    body: { id, action: paused ? "resume" : "pause", minutes },
  });
  settingsState.libs.busy = false;
  if (!d) return false;
  await loadLibraries();
  // 已弹问卷跟随模式切换（2026-11-30 boss 需求 2）：暂停/恢复成功后广播，
  // 让所有未作答卡片重拉 /effective-config 并切到新模式。
  // 同页走 CustomEvent（storage 事件本页收不到）；跨标签页写 localStorage ping。
  try {
    window.dispatchEvent(new CustomEvent(SCHEDULE_PAUSE_EVENT, { detail: { id } }));
    localStorage.setItem(SESSION_PREFS_KEY, MY_TAB + ":pause:" + Date.now());
  } catch (_) { /* 通知失败不影响暂停本身 */ }
  return true;
}

// ── 删除二次确认（2026-11-24 boss 需求 1）────────────────────────────
// 所有删除类操作不再直接执行：先弹面板内确认气泡，点「确定」才走到这里。
// 误删风险来自 ✕ 按钮小 + 卡片密集；二次确认把「点击」与「执行」拆开。
function requestDeleteConfirm(kind: string, id: string, name: string): void {
  settingsState.delConfirm = { kind, id, name };
  settingsRenderPanel();
}

async function executeConfirmedDelete(): Promise<void> {
  const dc = settingsState.delConfirm;
  settingsState.delConfirm = null;   // 无论成功失败都先收起气泡
  if (!dc) { settingsRenderPanel(); return; }
  const id = dc.id;
  if (dc.kind === "ts") {
    await deleteSchedule(id);
  } else if (dc.kind === "ps") {
    const ps = settingsState.libs.paramSets
      .filter((x: any) => String(x.id) === id)[0];
    const usedBy = ((ps && ps.used_by) || []).length;
    const ok = await deleteParamSet(id, false);
    if (!ok && usedBy) {
      // 409：引用冲突。这里**不自动 force** —— 强制删除会清空策略的引用，
      // 属于有副作用的动作，必须让用户明确选择（与原实现同一口径）。
      settingsState.libs.msg += "（如需强制删除，请先在时间策略里解除引用）";
    }
  } else if (dc.kind === "np") {
    const np = settingsState.libs.notifyProfiles
      .filter((x: any) => String(x.id) === id)[0];
    const usedBy = ((np && np.used_by) || []).length;
    const ok = await deleteNotifyProfile(id, false);
    if (!ok && usedBy) {
      settingsState.libs.msg += "（如需强制删除，请先在时间策略里解除引用）";
    }
  } else if (dc.kind === "tpl") {
    const res = await deleteTemplate(id);
    if (res && res.ok === false) {
      settingsState.saveMsg = String(res.error || res.detail || "删除失败（内置模板不可删除）");
    } else {
      settingsState.saveMsg = "模板已删除";
      reloadTemplates();
    }
  }
  settingsRenderPanel();
}



/** Pull the session-override list once, then repaint.  Read-only: the settings
 *  UI is still a preview and never writes an override. */
let _sessLoading = false;
/** Effective value for one key: unsaved draft first, then the fetched config.
 *
 *  Reading through this function is what makes an edit visible immediately
 *  without a round-trip, while still falling back to the server's merge.
 */
function cfgValue(key: string, fallback?: any, scope?: "global" | "session"): any {
  if (key in settingsState.draft) return settingsState.draft[key];
  if (scope === "global") {
    // 全局页只认磁盘上的全局值；缺键才回落到内建默认，绝不取会话覆盖值。
    // 2026-11-13：优先用后端回的 global_config 原始值（不受会话覆盖干扰），
    // 老后端没这字段时退回 globalCfg。
    const g = (settingsState.cfg && settingsState.cfg.globalConfig)
      || settingsState.globalCfg;
    if (g && key in g) return g[key];
    return fallback;
  }
  // ── 会话页签（2026-11-13 用户报「页签数据显示错层」的修复点）────────
  //
  // 旧写法读 `settingsState.cfg.config`，那是**当前生效值**。切到默认模式
  // 后 active_scope=default，生效值 = 全局值 → 会话页签显示成全局数据；
  // 点保存时 set_scope 一改，生效值立刻变回会话覆盖，页签"突然刷新"。
  //
  // 现在读**会话层原始覆盖**（sessionConfig）：
  //   · 有值 → 显示会话自己存的值（哪怕此刻不是会话模式，磁盘上还在）
  //   · 无值 → 显示 undefined 的语义：这项本会话没覆盖，回落内建默认，
  //            而不是拿全局值冒充"会话值"
  // 仅在老后端（无 sessionConfig 字段）时才退回读生效值。
  const eff = settingsState.cfg && settingsState.cfg.config;
  const sess = settingsState.cfg && settingsState.cfg.sessionConfig;
  if (sess) {
    // 会话页签 = 「本会话实际会用的值」= 会话覆盖 ⊕ 全局继承
    // 本会话没覆盖的键，会话模式下本来就继承全局值，所以要如实显示全局值，
    // 不能显示内建默认（那会和实际生效结果不符）。
    if (key in sess) return sess[key];
    const g = (settingsState.cfg && settingsState.cfg.globalConfig)
      || settingsState.globalCfg;
    if (g && key in g) return g[key];
    return fallback;
  }
  if (eff && key in eff && settingsState.cfg
      && settingsState.cfg.has_session === true) {
    // 兜底：老后端且本会话确实有覆盖，生效值就是会话值，可安全使用。
    return eff[key];
  }
  if (eff && key in eff && !(settingsState.cfg && settingsState.cfg.has_session)) {
    // 老后端 + 无会话覆盖：没有"会话值"可言，按未设置处理。
    return fallback;
  }
  return fallback;
}

/** Is `model_id` the server-resolved「跟随当前对话模型」value?
 *
 *  服务端在 `_fill_follow_active` 里给出 `__follow_active__`：真值表示
 *  `model_id` 不是用户显式配置的，而是解析该会话的对话模型得来。
 *  卡片胶囊和设置页模型行都用它标注来源，两边读同一个标记，不会各说各话。
 */
function cfgFollowActive(): boolean {
  const cfg = settingsState.cfg && settingsState.cfg.config;
  return !!(cfg && (cfg as any).__follow_active__ === true);
}

/** `model_id` was EXPLICITLY stored as empty for this chat (user cleared it).
 *
 *  与「跟随中」是两回事（用户裁定 2026-11-04）：
 *    • 跟随中   → 服务端解析出实际模型 + __follow_active__=true，不标 session
 *    • 显式设空 → 磁盘上真的写过空串（__sources__.model_id === "session" 且值空）
 *  后者是用户主动清掉的选择，提示语必须不同，不能假装还在跟随。
 */
function cfgExplicitEmpty(key: string): boolean {
  const cfg = settingsState.cfg && settingsState.cfg.config;
  if (!cfg) return false;
  const src = (cfg as any).__sources__;
  const v = (cfg as any)[key];
  return !!(src && src[key] === "session" && (v === "" || v === null));
}

/** Record an edit.  Nothing is sent until the user presses save. */
function cfgEdit(key: string, value: any): void {
  // revert 基准必须是「当前页签所写存储层」的现值，不能用生效值一刀切：
  //   默认/全局页写全局磁盘 → 基准 = globalCfg[key]
  //   会话页写会话覆盖     → 基准 = 生效值（与该页显示一致）
  // 旧实现一律拿生效值当基准：默认页把「只用推荐」改成「人工」时，生效值
  // （来自会话覆盖）恰是 manual → 误判成「改回原值」删掉 draft → 高亮不动
  // 且保存按钮灰，用户看到的就是「无法选择人工」（2026-11-12 用户报告）。
  let current: any;
  const _cfg = settingsState.cfg;
  if (settingsState.scope === "global") {
    // 全局页基准 = 全局层原始值（与 cfgValue 的 global 分支同一来源）
    const g = (_cfg && _cfg.globalConfig) || settingsState.globalCfg || {};
    current = key in g ? g[key] : undefined;
  } else {
    // 会话页基准 = 会话覆盖 ⊕ 全局继承（必须与 cfgValue 会话分支逐字一致，
    // 否则「显示值」与「还原基准」不同源，会导致明明改了值却判成未改动，
    // 或反之把没变的键判成脏）。
    const sess = _cfg && _cfg.sessionConfig;
    if (sess) {
      if (key in sess) {
        current = sess[key];
      } else {
        const g = (_cfg && _cfg.globalConfig) || settingsState.globalCfg || {};
        current = key in g ? g[key] : undefined;
      }
    } else {
      // 老后端兜底：无分层数据时才退回生效值
      const cfg = _cfg && _cfg.config;
      current = cfg && key in cfg ? cfg[key] : undefined;
    }
  }
  if (current === value) {
    // Reverting to the saved value clears the dirty mark for this key.
    delete settingsState.draft[key];
  } else {
    settingsState.draft[key] = value;
  }
  settingsState.saveMsg = "";
  settingsRenderPanel();
}

function cfgDirtyCount(): number {
  return Object.keys(settingsState.draft).length;
}

/** Load the PURE global defaults (no session override merged in).
 *
 *  「全局默认」页必须显示磁盘上的全局值本身，而不是本会话的生效值，
 *  否则会话覆盖会看起来"污染"了全局（2026-11-04 用户裁定）。
 */
async function loadGlobalCfg(): Promise<void> {
  try {
    const resp = await fetch(apiUrl("/question-modal/prefs"), { headers: authHeaders() });
    if (!resp.ok) return;
    const d = await resp.json();
    const p = (d && d.prefs) || {};
    settingsState.globalCfg = p && typeof p === "object" ? p : {};
    // US-020: 把自定义 API 的配置同步进本地草稿（apiDemo）。
    // 为什么不直接用 cfgValue 渲染而要多这份草稿：参数行是**数组**，
    // 增删行/改键名需要逐字符重建（受控输入），每改一个字符就回写后端会
    // 造成大量请求。草稿在本地累积，由页面「保存」统一提交（见卡片说明）。
    try { apiDemoFromCfg(settingsState.globalCfg); } catch (_) { /* ignore */ }
    try { settingsRenderPanel(); } catch (_) { /* closed */ }
  } catch (_) { /* keep whatever we had */ }
}

/** 拉取通知频道可用状态（后端判定「enabled + 凭据 + 有真实会话」）。
 *
 *  为什么不让前端自己判断（2026-11-14 用户裁定 q2）：这三项数据都在宿主侧
 *  （agent.json / chats.json），前端拿不到；若前端另写一套判断，就会出现
 *  「面板显示可用、发出去却失败」的不一致。 */
async function loadNotifyChannels(): Promise<void> {
  try {
    const resp = await fetch(apiUrl("/question-modal/notify/channels"), {
      headers: authHeaders(),
    });
    if (!resp.ok) return;
    const d = await resp.json();
    settingsState.notifyChannels = Array.isArray(d && d.channels) ? d.channels : [];
    settingsState.notifyCurrent = String((d && d.effective) || "off");
    // 双场景当前值（2026-11-19）：迁移已在后端 resolve_effective 完成，
    // 这两个值就是「此刻实际会用的渠道」。
    settingsState.pcCurrent = String((d && d.pc_current) || "off");
    settingsState.bgCurrent = String((d && d.bg_current) || "off");
    try { settingsRenderPanel(); } catch (_) { /* closed */ }
  } catch (_) { /* 探测失败不阻塞面板：保持上次结果 */ }
}

/** 拉取某频道的测试历史（落盘数据，刷新/换设备仍在）。
 *
 *  2026-11-14 用户报缺陷后新增：测试结果必须**可事后查看**，
 *  而不是测完就随下拉框重渲染消失。
 */
async function loadNotifyTestLog(channel: string): Promise<void> {
  if (!channel || channel === "off") return;
  try {
    const resp = await fetch(
      apiUrl("/question-modal/notify/test-log?channel=" + encodeURIComponent(channel)),
      { headers: authHeaders() },
    );
    if (!resp.ok) return;
    const d = await resp.json();
    settingsState.notifyLog = {
      ...settingsState.notifyLog,
      [channel]: Array.isArray(d && d.items) ? d.items : [],
    };
    try { settingsRenderPanel(); } catch (_) { /* closed */ }
  } catch (_) { /* 拉不到就保持上次缓存，不影响已显示的最近一条 */ }
}

/** 测试发送一个频道（q4 闸门：测试通过才允许真正投递）。 */
async function notifyTest(channel: string): Promise<void> {
  if (!channel || channel === "off") return;
  settingsState.notifyTesting = channel;
  settingsState.notifyMsg = { ...settingsState.notifyMsg, [channel]: "发送中…" };
  try { settingsRenderPanel(); } catch (_) { /* closed */ }

  let text = "";
  let d: any = null;
  try {
    const resp = await fetch(apiUrl("/question-modal/notify/test"), {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ channel }),
    });
    d = await resp.json().catch(() => ({}));
    if (d && d.delivered) {
      // 上游 wechat 渠道会返回 500 但实际已送达（已知缺陷，用户裁定不改），
      // 后端已归一化成 delivered:true 并带 note —— 对用户只说「已送达」，
      // 不把上游的格式问题暴露成"失败"，避免误以为配置错了。
      text = d.note ? "✓ 已发送（" + d.note + "）" : "✓ 测试消息已送达";
    } else {
      text = "✗ " + ((d && (d.error || d.reason)) || "测试失败");
    }
  } catch (e: any) {
    text = "✗ 请求失败：" + String((e && e.message) || e);
  }
  settingsState.notifyTesting = "";
  settingsState.notifyMsg = { ...settingsState.notifyMsg, [channel]: text };
  // 后端已把这次结果落盘，并随响应带回该频道的历史 —— 直接采纳，
  // 这样「测试结果」不依赖任何后续请求即可显示且可回看。
  const hist = (d && Array.isArray(d.history)) ? d.history : null;
  if (hist) {
    settingsState.notifyLog = { ...settingsState.notifyLog, [channel]: hist };
  }
  await loadNotifyChannels();
  if (!hist) await loadNotifyTestLog(channel);
  try { settingsRenderPanel(); } catch (_) { /* closed */ }
}

/** Persist the draft to the ACTIVE scope.
 *
 *  global  → POST /prefs          (all conversations)
 *  session → POST /session-prefs  (this chat only)
 *  A session save of a key that equals its global value is still stored: the
 *  user asked for an override, not for a value.
 */
async function cfgSave(): Promise<void> {
  // 无未保存修改也允许保存（用户裁定 2026-11-12：切到某个作用域后，
  // 即使没有改动也要能点保存，把当前显示值固化到目标作用域）。
  if (settingsState.saving) return;
  const keys = Object.keys(settingsState.draft);
  const isSession = settingsState.scope === "session";
  const patch: Record<string, any> = {};
  keys.forEach((k) => { patch[k] = settingsState.draft[k]; });
  if (!keys.length && !isSession) {
    // 全局页无改动时点保存 = 把当前全局值原样写回（幂等但语义完整）；
    // 后端白名单会过滤掉未知键。
    const g = settingsState.globalCfg || {};
    Object.keys(g).forEach((k) => { if (!(k in patch)) patch[k] = g[k]; });
  }

  if (!keys.length && isSession) {
    // ── 会话页「无改动直接保存」= 切到会话模式（2026-11-13 方案 D1）────
    //
    // 用户原话：「我点击会话模式并保存，右上角的并没有切换到会话模式，
    // 还是上次的默认模式，且我在关闭 ui 后再次激活 ui 时，自动切换到默认模式」。
    //
    // 根因：无改动时 patch = {}，而空 settings 的旧语义是**清空整条覆盖**
    // → has_session 变 false → 胶囊显示默认模式 → 重开仍是默认模式。
    //
    // D1 修法：不再靠"补 5 项值"来建立覆盖（那会把会话钉死在保存那一刻的
    // 全局值上），而是发一个显式标记 `set_scope: "session"`。
    // 覆盖率意味着"这个会话用自己的哪几项"；只切模式时**一项都不用写**，
    // 未设置的键天然继续跟随全局 —— 这正是用户要的
    //「会话模式 = 会话页五项 + 全局配置 + 提示词」。
    //
    // 因此这里刻意什么都不补：patch 保持为空，由 set_scope 完成切换。
  }

  // ── 「双保险」整批固化：已删除（2026-11-13 用户需求 3/4 裁定）────────
  //
  // 这里原有一段：会话保存时，把**当前生效值**里其余 SESSION_KEYS 一并塞进
  // patch，理由是「万一后端又被改回替换语义，也不会抹掉用户其它设置」。
  //
  // 实际后果与初衷相反，是用户反复报告的那条症状的根因：
  //   只改 1 项 → 保存后该会话被固化成 5 项完整覆盖 → 这些键钉死在保存那一刻
  //   → 之后改「默认模式」，该会话再也看不到变化
  //   → 用户视角：「某个会话一改，所有会话都跟着变」「默认模式覆盖所有配置」。
  //
  // 实测证据（修复前）：session_prefs 里两个会话各 5 个键覆盖，
  // 其中 4 个键的值与全局**完全相同**、不同的键为 0 个 —— 纯固化产物，
  // 用户从未选择过它们。
  //
  // 修法原则（用户裁定）：
  //   · 需求 3：会话覆盖 = 用户在该会话里**显式改动**的键，一个不多
  //   · 需求 4：默认模式（全局）与会话层互不污染，各自独立保存
  //   · 后端已是合并语义（POST /session-prefs 只 update 传入的键），
  //     不需要、也不允许前端再补一份「完整生效值」。

  settingsState.saving = true;
  settingsState.saveMsg = "";
  settingsRenderPanel();

  try {
    // 2026-11-23 架构重构：会话层已下线，保存**只有一条路径** `POST /prefs`
    // （写全局基础配置）。
    //
    // 原先这里按 isSession 二选一跳 `/session-prefs` —— 那个端点的后端实现
    // 现在返回 410，一旦有调用就会让用户看到「保存失败（410）」。
    // 目前 isSession 恒为 false（scopeChoice 不再产生 "session"）所以碰不到，
    // 但这属于**靠巧合不出错**的死分支，留着迟早被后人改回去踩中，必须删掉。
    const url = "/question-modal/prefs";
    const body: any = patch;
    const resp = await fetch(apiUrl(url), {
      method: "POST", headers: authHeaders(), body: JSON.stringify(body),
    });
    const d = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      settingsState.saving = false;
      settingsState.saveMsg = (d && d.detail) ? String(d.detail) : ("保存失败（" + resp.status + "）");
      settingsRenderPanel();
      return;
    }
    // ★ 2026-11-17（契约 API_CONTRACT_v5 CHG-001 / 评审 R-5）：
    //   全局保存走 `/prefs`，该端点现在是「部分成功」语义 ——
    //   HTTP 200 只代表请求被受理，不代表每个键都写进去了。
    //   不判 rejected 的话，「改 X 保存、实际被拒」会让界面显示保存成功。
    const _rej: any[] = Array.isArray(d && d.rejected) ? d.rejected : [];
    if (_rej.length) {
      settingsState.saving = false;
      const detail = _rej
        .map((r: any) => `${r.key}：${r.reason || "取值不合法"}`)
        .join("；");
      settingsState.saveMsg = "部分设置未生效 —— " + detail;
      settingsRenderPanel();
      // 合法项已经写进去了，draft 必须清掉已生效部分以外的内容会误导，
      // 这里保守起见整份保留 draft，让用户看到"还没保存成功"，
      // 而不是假装都存好了（宁可让他再点一次，也不要谎报成功）。
      return;
    }
    settingsState.saving = false;
    settingsState.draft = {};
    // The next card must not read the pre-save snapshot.
    invalidateConfigCache();

    // ── 并发覆盖提示（2026-11-13 需求 2）──────────────────────────────
    //
    // 用户裁定：不弹窗、不阻断保存（后写为准），只在页面上标注
    // 「设置已于 <时间> 被其它位置修改」。
    // 后端只对「客户端明确看过（seen 里有该键）」的键做判定，所以卡片上的
    // 即时切换、脚本调用都不会产生噪音。
    const conf: any[] = Array.isArray(d && d.conflicts) ? d.conflicts : [];
    settingsState.conflictNote = "";
    if (conf.length) {
      const fmt = (ts: number): string => {
        try {
          const dt = new Date(ts * 1000);
          const pad = (n: number) => (n < 10 ? "0" + n : String(n));
          return (dt.getMonth() + 1) + "-" + pad(dt.getDate()) + " "
            + pad(dt.getHours()) + ":" + pad(dt.getMinutes()) + ":"
            + pad(dt.getSeconds());
        } catch (_) { return ""; }
      };
      const latest = conf.reduce(
        (mx, c) => Math.max(mx, Number(c && c.at) || 0), 0,
      );
      const names = conf.map((c) => String((c && c.key) || "")).filter(Boolean);
      settingsState.conflictNote = "设置已于 " + fmt(latest)
        + " 被其它位置修改，本次已按后写入的值覆盖"
        + (names.length ? "（" + names.join("、") + "）" : "") + "。";
    }

    // 保存成功后同步新的 key_ts 基线：否则紧接着再保存一次，会把「我自己
    // 刚写的时间」当成「别人改的」而误报冲突。
    try {
      const kt = (d && d.key_ts) || {};
      if (kt && typeof kt === "object") {
        settingsState.keyTs = Object.assign({}, settingsState.keyTs, kt);
      }
    } catch (_) { /* 提示数据缺失不影响保存成功 */ }

    // 保存成功文案统一在下面按 switchedTo 分支给出（原本这里先赋一次
    // "已保存为全局默认（对所有会话生效）"，随后又被覆盖 —— 既与 D1 语义
    // 不符，也是永远不会生效的死代码，一并移除）。
    // 全局值变了要重新读，否则全局页还显示旧值
    if (!isSession) void loadGlobalCfg();

    // ── 保存后同步（2026-11-23 架构重构后简化）──────────────────────
    //
    // 原实现（约 100 行）有三件事，随会话层下线全部失去意义：
    //   ① 保存即切换运行模式（session ↔ default）—— 两个模式已合并，没有可切的了
    //   ② POST /session-prefs set_scope —— 该端点现在返回 410，调用必失败
    //   ③ 按模式拼接「已切换到会话模式/默认模式」的提示 —— 会向用户报告
    //      一次不存在的切换（旧文案暗示的功能已经删了，属于谎报）
    //
    // 现在只需如实说「已保存」，具体保存到哪由 footer 的说明承担。
    settingsState.saveMsg = "已保存";
    void fetchEffectiveConfig(
      settingsState.chatId, true, settingsState.sessionId, settingsState.agentId,
    ).then((nd) => {
      if (nd) { settingsState.cfg = nd; }
      try { settingsRenderPanel(); } catch (_) {}
    }).catch(() => {});
  } catch (e: any) {
    settingsState.saving = false;
    settingsState.saveMsg = "保存请求失败：" + (e && e.message ? e.message : e);
  }
  try { settingsRenderPanel(); } catch (_) {}
}

/** Discard edits (used by the close-confirm flow). */
function cfgDiscard(): void {
  settingsState.draft = {};
  settingsState.saveMsg = "";
}

/** 关闭面板时清掉所有「编辑态 / 未保存新建」草稿（boss 2026-11-28 反馈）。
 *  这些是模块级变量，之前 onClose 只清 cfgDirty 草稿，导致：
 *  ① 编辑已有条目点 ✕ 后重开仍停在编辑态；
 *  ② 新建条目没保存点 ✕ 后重开仍是新建卡片（未丢弃）。
 *  关闭 = 放弃所有未保存的编辑/新建，重开一律回到正常查看态。
 */
function cfgResetEditors(): void {
  settingsState.schedEdit = "";
  settingsState.schedDraft = null;
  paramSetDraft = null;
  notifyProfileDraft = null;
  settingsState.tplEdit = null;
  settingsState.delConfirm = null;
}

// ── 提示词页的模板 CRUD ──────────────────────────────────────────────
//
// The tab used to render three dead buttons (no onClick) over a hard-coded
// two-row list.  Everything now goes through the real endpoints, and the list
// is whatever the server returns, so a newly added template shows up here and
// in the 分析页 template dropdown (both read the same source).

/** Re-pull the template library and repaint. */
function reloadTemplates(): void {
  void fetchTemplates().then((res) => {
    settingsState.templates = ((res && res.items) || []).filter((t: any) => t && t.id);
    settingsState.templateOptions = settingsState.templates.map((t: any) => t.id);
    try { settingsRenderPanel(); } catch (_) { /* panel closed */ }
  }).catch(() => {});
}

function tplStartNew(): void {
  settingsState.tplEdit = {
    id: "", name: "", system_prompt: "", user_prompt: "",
  };
  settingsState.saveMsg = "";
  settingsRenderPanel();
}

function tplStartEdit(id: string): void {
  const t = settingsState.templates.filter((x: any) => x.id === id)[0];
  if (!t) return;
  // 读入时兼容后端字段名（system/user）与旧命名（system_prompt/prompt）。
  // 内部编辑器统一用 system_prompt / user_prompt 作为表单字段名，保存时再映射。
  settingsState.tplEdit = {
    id: String(t.id),
    name: String(t.name || ""),
    system_prompt: String(t.system || t.system_prompt || t.prompt || ""),
    user_prompt: String(t.user || t.user_prompt || ""),
  };
  settingsState.saveMsg = "";
  settingsRenderPanel();
}

function tplEditField(field: string, value: string): void {
  try { (window as any).__qmDbg = ((window as any).__qmDbg || []).concat([field + "=" + String(value).slice(0, 12)]); } catch (_) {}
  if (!settingsState.tplEdit) return;
  (settingsState.tplEdit as any)[field] = value;
  // 受控输入必须重绘，否则 value 会停在旧值、输入看起来被清空。
  // 编辑器块的 key 只随「编辑哪个模板」变化（不随输入变化），
  // 所以重绘不会重挂载 textarea，光标位置得以保留。
  settingsRenderPanel();
}

function tplCancelEdit(): void {
  settingsState.tplEdit = null;
  settingsRenderPanel();
}

async function tplSave(): Promise<void> {
  const e = settingsState.tplEdit;
  if (!e || settingsState.tplBusy) return;
  // 兜底：以 DOM 里的实际值为准。
  // 面板走 ReactDOM.render 重绘，受控 state 与 DOM 之间存在一帧延迟；
  // 用户刚打完字就点保存时读到旧 state 会误判为空。DOM 才是用户真正看到的。
  try {
    const root = typeof document !== "undefined"
      ? document.getElementById("qm-settings-root") : null;
    if (root && typeof root.querySelector === "function") {
      ["name", "system_prompt", "user_prompt"].forEach((k) => {
        const el = root.querySelector('[data-qm-tpl-field="' + k + '"]');
        if (el && typeof el.value === "string" && el.value !== "") (e as any)[k] = el.value;
      });
    }
  } catch (_) { /* DOM 不可用则只用 state */ }
  const name = String(e.name || "").trim();
  // Client-side guard only mirrors the server: an unnamed template cannot be
  // told apart in the 分析页 dropdown, so reject it here for a faster message.
  if (!name) { settingsState.saveMsg = "模板名称不能为空"; settingsRenderPanel(); return; }
  settingsState.tplBusy = true;
  settingsRenderPanel();
  // 字段名必须与后端 TemplateBody 一致：id / name / **system** / **user**。
  // 早前用 system_prompt / user_prompt 发送，服务端按 system 取值 → 恒为空 →
  // 表现为「输入框有内容，保存却提示系统提示词不能为空」。
  const payload = {
    id: e.id || ("tpl-" + Date.now().toString(36)),
    name,
    system: e.system_prompt,
    user: e.user_prompt,
  };
  const res = await saveTemplate(payload);
  settingsState.tplBusy = false;
  if (res && res.ok === false) {
    settingsState.saveMsg = String(res.error || res.detail || "保存失败");
    settingsRenderPanel();
    return;
  }
  settingsState.tplEdit = null;
  settingsState.saveMsg = e.id ? ("模板「" + name + "」已更新") : ("模板「" + name + "」已创建");
  reloadTemplates();
  settingsRenderPanel();
}

/** 需求 1（2026-11-24）：删除入口只弹面板内确认气泡（原生 window.confirm
 *  不是气泡形态，且阻塞宿主渲染）；真正删除在 executeConfirmedDelete 的
 *  tpl 分支（含失败提示与 reloadTemplates）。 */
function tplDelete(id: string): void {
  const t = settingsState.templates.filter((x: any) => x.id === id)[0];
  requestDeleteConfirm("tpl", id, String((t && t.name) || id));
}

/** Resolve the chat this panel should target, then PULL the lock.
 *
 *  Locking at open time (not at save time) is what makes a save unambiguous:
 *  the user could hop to another conversation while the modal is open. */
function openSettingsPanel(): void {
  settingsState.visible = true;
  // The host exposes only session_id; the server resolves it to a chat UUID.
  settingsState.chatId = "";          // unknown client-side, resolved server-side
  settingsState.sessionId = currentSessionId();
  // ★ 必须清掉上一次打开时的配置快照（2026-11-13 用户报的场景根因之一）。
  //
  // `settingsState` 是模块级单例，`cfg` 只在拉取成功时被赋值、**从不清空**。
  // 于是：在会话1（有覆盖）关掉面板 → 切到会话2 打开 → 在异步拉取返回前，
  // 胶囊读到的是**会话1 的 cfg.has_session=true** → 显示「会话模式」，
  // 用户看到的就是「会话2 怎么也显示会话模式 / 会话1 变成默认模式」这类错乱。
  // 清空后首帧按「无会话覆盖」渲染（保守），真实值到达再纠正。
  settingsState.cfg = null;
  settingsState.cfgError = "";
  // 模型与模板候选：只在设置面板用，异步补齐即可。
  void loadSettingsOptions();
  // （「挂起释放阈值」不再单独发请求：主配置响应里就含 release_after_sec，
  // 在 loadEffectiveConfigIntoSettings 成功分支里同步 —— 2026-11-19。）
  settingsState.agentId = _hostAgentId || (() => {
    try { return host().getSelectedAgentId ? host().getSelectedAgentId() : ""; }
    catch (_) { return ""; }
  })();
  invalidateConfigCache();
  // 每次打开面板递增一个序号。异步回调里只有「本次」的回调才允许改页签，
  // 避免上一次打开的迟到回调把这一次的初始页签覆盖掉。
  const openSeq = ++_settingsOpenSeq;
  // ★ 首帧「未定」态：页签条不高亮任何一项，内容区显示加载骨架。
  //
  // 历史演变（务必看完整因果再改）：
  //   2026-11-13 早先：这里同步强制 `tab = "default"` 再等异步纠正。
  //     目的是防「上一会话的页签残留」（从会话1 关掉再开会话2，会先显示
  //     会话1 的页签，观感像串了）。副作用是**当前用户报的闪烁**：
  //     本会话明明是会话模式，却先画「默认模式」再跳过去 ——
  //     实测 229ms(0ms 延迟) / 296ms(120ms) / 454ms(400ms)，网络越慢越明显。
  //
  //   现在（用户 2026-11-13 问卷裁定 = 方案A）：
  //     `tab = ""`（未定）→ 页签条**不高亮任何项**、内容区显示加载骨架。
  //     两个目标同时满足：
  //       · 不会先画错页签（根本没有高亮项，谈不上"错"）
  //       · 也不会显示上一会话残留（残留的是内容，已被骨架取代）
  //     数据到达后在 onDone 里一次性定鼎，全程只呈现一个确定结果。
  settingsState.scopeChoice = "";
  settingsState.tab = "";
  settingsState.scope = "global";
  settingsState.draft = {};
  settingsState.saveMsg = "";
  settingsState.conflictNote = "";
  settingsRenderPanel();
  // 打开时先拉配置，拉到后给定右上角选择器的「初始选中值」与面板初始页签
  // （用户裁定 2026-11-12：右上角不再自动识别切换，改为手动选择；未手动
  // 选择前按「本会话是否有覆盖」给定初始值——有→会话模式，无→默认模式）。
  // loadEffectiveConfigIntoSettings 是 void 的（内部管理加载与回调队列），
  // 用它的 onDone 回调在配置到达后执行初始化。
  loadEffectiveConfigIntoSettings(() => {
    // 迟到的回调（面板已经被重新打开过）不许改页签（2026-11-13）。
    if (openSeq !== _settingsOpenSeq) return;
    // 2026-11-23 架构重构：会话模式/默认模式已合并为「统一配置」。
    //
    // 初始页签固定为「时间策略」—— 它是这套配置的入口（先看到"现在按哪条
    // 策略在跑"，再进运行参数改细节）。不再按 has_session 分叉：那个判据
    // 随会话层一起没了意义，留着会让首屏落在一个已不存在的页签上。
    settingsState.scopeChoice = "global";
    settingsState.tab = "schedule";
    settingsState.scope = "global";
    settingsState.draft = {};
    settingsState.saveMsg = "";
    // 打开面板这一刻的「各键最后写入时间」。保存时原样发回成为 `seen`，
    // 后端比对后就能发现「这个键在我编辑期间被别处改过」（需求 2）。
    // 必须在这里取：之后用户改动 draft 会改值，但「我什么时候看到的」
    // 是固定的，不能随渲染漂移。
    settingsState.keyTs = Object.assign(
      {}, (settingsState.cfg && settingsState.cfg.keyTs) || {},
    );
    settingsState.conflictNote = "";
    settingsRenderPanel();
    // 初始打开也要把全局值拉齐：运行参数 › 默认参数 页的 cfgValue 走
    // globalCfg ?? 出厂默认，globalCfg 为空时整页显示的是出厂默认而非
    // 当前磁盘全局值——用户改完保存、重开看到的就是出厂默认，像
    // 「没保存生效」（2026-11-12 用户多次复测反馈的根因）。
    // 现在默认落在时间策略页，但用户随时会切到运行参数，所以照旧预拉。
    void loadGlobalCfg();
    // 通知频道状态（可用性 + 测试结果）每次打开面板都刷一次：宿主侧配置
    // （如微信刚绑定、刚产生第一条会话）会在面板关闭期间变化，缓存会显示
    // 过期的「不可用」。
    void loadNotifyChannels().then(() => {
      // 打开面板即把当前选中频道的历史一并拉齐 —— 用户一进来就能看到
      // 「上次测试是什么时候、成功还是失败」，不必先点一次测试。
      const ch = String(settingsState.notifyCurrent || "off");
      if (ch && ch !== "off") void loadNotifyTestLog(ch);
    });
  });
}

/** 拉取「挂起超时自动释放」的当前生效值，填入 st.threshold。
 *
 *  ★ 2026-11-17（REQ-2026-0072 REQ-003 / TASK-006）：
 *    缺陷症状（boss 原话）：「挂起清理，挂起超时自动释放无保存」。
 *
 *    根因：`settingsState.stale.threshold` 初值是 `null`，而唯一的赋值点是
 *    `applyStaleResult()` —— 它只在**点「扫描」**或**改下拉之后**才被调用。
 *    `openSettingsPanel()` 只加载配置与通知频道，`onTabChange` 又只对
 *    `global`/`default` 调 `loadGlobalCfg()`。于是**一进页面下拉是空的**
 *    （显示「加载中…」），用户根本无从确认当前值，自然会认为"没保存"。
 *
 *    这里补上「进页签即拉一次」：打开面板时、切到挂起清理页时都调用。
 *
 *  ★ null 与 0 语义必须分开：null = 尚未取到（显示「加载中…」）；
 *    0 = 已关闭自动释放。把 null 渲染成 0 会让用户以为自己关掉了自动释放，
 *    而实际是后台还在跑（或反之）—— 这类"看起来一样"的语义混淆最难排查。
 */
let _staleThrLoading = false;
async function loadStaleThreshold(): Promise<void> {
  if (_staleThrLoading) return;
  _staleThrLoading = true;
  try {
    // 2026-11-19：带上当前会话身份（与主配置请求同源），避免发出
    // chat_id/session_id/agent_id 全空的请求。
    const cfg = await fetchEffectiveConfig(
      "", true, settingsState.sessionId, settingsState.agentId,
    );
    const v = (cfg && cfg.config && cfg.config.release_after_sec);
    // 只在拿到**数字**时赋值；取不到就保持 null（界面显示「加载中…」），
    // 绝不猜一个默认值顶上——那等于给用户看一个不存在的当前值。
    settingsState.stale.threshold =
      typeof v === "number" && isFinite(v) ? v : null;
  } catch (_) {
    settingsState.stale.threshold = null;   // 失败也保持"未取到"，不伪装成 0
  } finally {
    _staleThrLoading = false;
    try { settingsRenderPanel(); } catch (_) { /* panel closed */ }
  }
}

/** One provider and the models it offers — the two-column picker's data. */
type ProviderGroup = { id: string; name: string; models: string[] };

/** Model / template candidates for the 分析页 dropdowns. */
let _optLoading = false;
function loadSettingsOptions(): void {
  if (_optLoading) return;
  _optLoading = true;
  void Promise.all([fetchProviders(), fetchTemplates()]).then((res) => {
    _optLoading = false;
    const provs: any[] = (res[0] as any[]) || [];
    const tplRes: any = res[1] || {};
    // Grouped form: the picker shows a provider list and a model list side by
    // side, so the flat "provider:model" strings are no longer enough.
    settingsState.providerGroups = provs.map((p: any) => {
      const pid = String((p && (p.id || p.provider_id)) || "");
      const all = ((p && p.models) || []).concat((p && p.extra_models) || []);
      const models = all.filter(Boolean).map((m: any) => {
        const name = typeof m === "string" ? m : (m && (m.name || m.id)) || "";
        return name ? String(name) : "";
      }).filter(Boolean);
      return {
        id: pid,
        name: String((p && (p.name || p.title)) || pid),
        models,
      };
    }).filter((g: ProviderGroup) => g.id && g.models.length > 0);
    // Flat list kept for the "current value" display and for validating a
    // stored model_id that no longer exists in any provider.
    settingsState.modelOptions = settingsState.providerGroups
      .flatMap((g: ProviderGroup) => g.models.map((m) => g.id + ":" + m));
    settingsState.templates = ((tplRes.items || []) as any[]).filter((t: any) => t && t.id);
    settingsState.templateOptions = settingsState.templates.map((t: any) => t.id);
    try { settingsRenderPanel(); } catch (_) { /* panel closed */ }
  }).catch(() => { _optLoading = false; });
}

/** Split a stored `provider:model` value (model names may contain ':' too). */
function splitModelId(v: string): { provider: string; model: string } {
  const s2 = String(v || "");
  const i = s2.indexOf(":");
  if (i <= 0) return { provider: "", model: s2 };
  return { provider: s2.slice(0, i), model: s2.slice(i + 1) };
}

/** Pull the effective config once and repaint. */
let _cfgLoading = false;
/** 正在加载的请求所针对的会话（chatId + sessionId）。
 *
 *  2026-11-13（用户报「会话1 变成默认模式」）：此前只用一个布尔
 *  `_cfgLoading` 判「正在加载」，于是
 *    · 打开会话1 的面板 → 请求 flying，_cfgLoading=true
 *    · 立刻切到会话2 再打开 → 被这个布尔挡住，只登记回调、**不发请求**
 *    · 最终 cfg 永远是会话1 的 has_session=true → 会话2 也显示「会话模式」
 *  现在记下「这次加载是替哪个会话发的」，目标变了就必须重新发。
 */
let _cfgLoadingKey = "";
/** 等待本次配置加载完成的回调（打开面板自动切页签用）。 */
const _cfgDoneCbs: Array<() => void> = [];
function loadEffectiveConfigIntoSettings(onDone?: () => void): void {
  const target = settingsState.chatId;
  const reqKey = (target || "") + "|" + (settingsState.sessionId || "");
  if (_cfgLoading && _cfgLoadingKey === reqKey) {
    // 同一个会话正在加载：只登记回调，完成时一起执行。
    if (onDone) _cfgDoneCbs.push(onDone);
    return;
  }
  _cfgLoading = true;
  _cfgLoadingKey = reqKey;
  const done = () => {
    // 只有当没有更新的请求接管时才清标志，避免把新请求的 loading 状态误清。
    if (_cfgLoadingKey === reqKey) {
      _cfgLoading = false;
      _cfgLoadingKey = "";
    }
    const cbs = _cfgDoneCbs.splice(0);
    try { cbs.forEach((fn) => fn()); } catch (_) {}
  };
  if (onDone) _cfgDoneCbs.push(onDone);
  void fetchEffectiveConfig(
    target, true, settingsState.sessionId, settingsState.agentId,
  ).then((d) => {
    // A late response for a previous panel must not overwrite the live one.
    if (settingsState.chatId !== target) { done(); return; }
    if (d) {
      settingsState.cfg = d; settingsState.cfgError = "";
      // ── 策略库随主配置一起落到 state（US-024，2026-11-23）──────────
      //
      // 后端 /effective-config 已经返回 `libraries` 与 `schedule`，但早期
      // 版本这里只存了 cfg 本身，库数据没人接 —— 结果时间策略页永远显示
      // 「尚未配置时间策略」，而磁盘上明明有三条（实测暴露：UI 结构判据
      // 里 3 张卡渲染成 0 张）。这不是渲染问题，是数据没进 state。
      //
      // 在这里统一落库，前端就不必为了首屏再单独发一次 /libs：
      // /libs 只用于**写操作后的窄口径刷新**。
      try {
        const libs = (d as any).libraries;
        if (libs && typeof libs === "object") {
          settingsState.libs.paramSets = Array.isArray(libs.param_sets) ? libs.param_sets : [];
          settingsState.libs.notifyProfiles =
            Array.isArray(libs.notify_profiles) ? libs.notify_profiles : [];
          settingsState.libs.schedules = Array.isArray(libs.schedules) ? libs.schedules : [];
        }
        const sch = (d as any).schedule;
        settingsState.libs.activeId = (sch && sch.id) ? String(sch.id) : null;
      } catch (e) {
        // 库数据异常不该阻断整份配置生效：主配置仍然可用，
        // 只是策略页会空。留日志而不是静默。
        console.warn("[question-modal] 读取策略库失败", e);
      }
      // 打开面板即同步「挂起释放阈值」当前值（原 loadStaleThreshold 在
      // openSettingsPanel 里单独发一次请求的职责，2026-11-19 合并到这里）：
      // 主配置响应本就含 release_after_sec，单独再发一次不带会话身份的
      // effective-config 属于冗余请求，且空身份语义不完整。
      const _rv = d.config && (d.config as any).release_after_sec;
      settingsState.stale.threshold =
        (typeof _rv === "number" && isFinite(_rv)) ? _rv : null;
    }
    else {
      settingsState.cfgError = "读取配置失败（后端不可达）";
      // ★ 失败兜底（2026-11-13 方案A 的必备配套）。
      //   未定态（tab===""）靠"配置到达"来解除；若请求失败且不兜底，
      //   面板会**永远停在骨架**且页签永不高亮 —— 比原来的闪烁严重得多。
      //   这里退回「无覆盖」保守判定（默认模式页），与旧行为一致，
      //   并配合 cfgError 文案让用户知道值可能不是最新的。
      if (!settingsState.tab) {
        settingsState.tab = "default";
        settingsState.scopeChoice = "default";
        settingsState.scope = "global";
      }
    }
    done();
    try { settingsRenderPanel(); } catch (_) { /* panel closed */ }
  }).catch(() => {
    // 网络层异常同样不能让面板卡在骨架态（同 ⑦ 的理由）。
    if (!settingsState.tab) {
      settingsState.tab = "default";
      settingsState.scopeChoice = "default";
      settingsState.scope = "global";
      settingsState.cfgError = "读取配置失败（网络异常）";
    }
    done();
    try { settingsRenderPanel(); } catch (_) { /* panel closed */ }
  });
}

function loadSessionPrefsIntoSettings(): void {
  if (_sessLoading) return;
  _sessLoading = true;
  void fetchSessionPrefs().then((d) => {
    _sessLoading = false;
    settingsState.sessData = d;
    try { settingsRenderPanel(); } catch (_) { /* panel closed */ }
  }).catch(() => { _sessLoading = false; });
}

// 暂停倒计时定时器（2026-11-30）：只在设置面板打开且有暂停策略时每秒重绘，
// 让「暂停 mm:ss」实时递减；到点后端自然失效，前端下次重绘即消失。
let _qmPauseTick: any = null;
function qmSyncPauseTicker(): void {
  const on = settingsState.visible && Object.keys(settingsState.libs.pauses || {}).length > 0;
  if (!on) {
    if (_qmPauseTick) {
      const C: any = (typeof window !== "undefined" && (window as any).clearInterval)
        ? window : (typeof globalThis !== "undefined" ? globalThis : null);
      if (C && C.clearInterval) C.clearInterval(_qmPauseTick);
      _qmPauseTick = null;
    }
    return;
  }
  if (_qmPauseTick) return;
  const S: any = (typeof window !== "undefined" && typeof (window as any).setInterval === "function")
    ? window : (typeof globalThis !== "undefined" && typeof (globalThis as any).setInterval === "function"
      ? globalThis : null);
  if (!S) return;
  _qmPauseTick = S.setInterval(() => {
    // 到期项就地清掉，触发 ticker 自动停止；否则仅重绘倒数秒数。
    const nowSec = Date.now();
    let changed = false;
    for (const sid of Object.keys(settingsState.libs.pauses)) {
      if (settingsState.libs.pauses[sid].until * 1000 <= nowSec) {
        delete settingsState.libs.pauses[sid];
        changed = true;
      }
    }
    if (changed) void loadLibraries();   // 到期后重新拉一次，刷新 activeId 徽标
    else settingsRenderPanel();
  }, 1000);
}

function settingsRenderPanel(): void {
  const R = host().React;
  qmSyncPauseTicker();
  const ReactDOM = host().ReactDOM;
  if (!R) return;
  if (!ReactDOM || typeof ReactDOM.render !== "function") {
    // No renderer handle: fall back to an imperative antd dialog so the entry
    // still does something instead of silently doing nothing.
    if (settingsState.visible) {
      try {
        const antd = antdLib();
        if (antd && antd.Modal && typeof antd.Modal.info === "function") {
          antd.Modal.info({
            title: "问卷设置", centered: true, width: 480, okText: "关闭",
            content: "这里将用于配置问卷的行为与偏好。当前仅完成入口与窗口外壳，尚未接入任何设置项。",
          });
        }
      } catch (_) { /* ignore */ }
      settingsState.visible = false;
    }
    return;
  }
  if (!settingsPanelRoot) {
    // Detached container under <body> — deliberately outside the host tree.
    settingsPanelRoot = document.createElement("div");
    settingsPanelRoot.id = "qm-settings-root";
    document.body.appendChild(settingsPanelRoot);
  }
  ReactDOM.render(R.createElement(SettingsPanel, {
    R,
    open: settingsState.visible,
    onClose: () => {
      // Unsaved edits must not vanish silently — the user chose an explicit
      // save model, so discarding has to be an explicit choice too.
      if (cfgDirtyCount() > 0) {
        const ok = typeof window !== "undefined" && typeof window.confirm === "function"
          ? window.confirm("有未保存的修改，确定关闭并丢弃吗？")
          : false;
        if (!ok) return;
        cfgDiscard();
      }
      settingsState.visible = false;
      settingsState.saveMsg = "";
      // 2026-11-28：关闭面板 = 放弃所有未保存的编辑/新建草稿，
      // 重开一律回到正常查看态（编辑态/新建卡片不跨面板生命周期残留）。
      cfgResetEditors();
      // 2026-11-25：备份页瞬时提示不能跨面板生命周期残留（boss 反馈
      // 「关 UI 也不消失」）。关闭时清消息 + 撤销自动清除定时器。
      cfgBackupSetMsg("", "info");
      settingsRenderPanel();
    },
    tab: settingsState.tab,
    onTabChange: (t: string) => {
      // Remember the user's real choice before a global-only tab overrides it.
      settingsState.tab = t;
      // 2026-11-12：右上角作用域选择器移除后，「会话模式 / 默认模式」页签
      // 本身就是作用域选择入口。点这两个页签要记住选择（localStorage），
      // 2026-11-13 用户裁定：**不再把页签选择写进 localStorage**。
      // 那条记忆是全局键（所有会话共用），会让「会话2 选了默认模式」串到
      // 会话1 的显示上。现在页签只是"看哪一页"，不持久化；
      // 每次打开面板都按本会话真实的 has_session 决定初始页签。
      if (t === "session" || t === "default") {
        settingsState.scopeChoice = t;
      }
      // Scope follows the tab now (no switcher): 当前会话 writes overrides,
      // every other tab writes the global defaults.
      settingsState.scope = TAB_IS_SESSION(t) ? "session" : "global";
      // The result banner belongs to the save that just happened; leaving it up
      // while browsing another tab reads as "this tab was saved too".
      settingsState.saveMsg = "";
      // Switching scope invalidates the draft: a half-edited global value must
      // not be saved onto the session (or vice versa).
      settingsState.draft = {};
      settingsRenderPanel();
      loadEffectiveConfigIntoSettings();
      // 诊断页需要缓存清单；打开就拉，避免显示「正在读取」后一直空着。
      // default / global 两页都读写全局磁盘值，切过去就刷新。
      if (t === "global" || t === "default") void loadGlobalCfg();
      // 挂起清理页的阈值也必须在**切过去时**拉一次（TASK-006）：
      // 面板是长期存在、靠 open 开关的，只在打开时拉不够 —— 用户可能在
      // 面板开着的情况下从别的页签切过来，那时 threshold 仍是 null。
      if (t === "stale") void loadStaleThreshold();
    },
    scope: settingsState.scope,
    scopeChoice: settingsState.scopeChoice,
    sessData: settingsState.sessData,
    cfg: settingsState.cfg,
    cfgError: settingsState.cfgError,
    chatId: settingsState.chatId,
    dirtyCount: cfgDirtyCount(),
    saving: settingsState.saving,
    saveMsg: settingsState.saveMsg,
    conflictNote: settingsState.conflictNote,
    modelOptions: settingsState.modelOptions,
    templateOptions: settingsState.templateOptions,
    providerGroups: settingsState.providerGroups,
    templates: settingsState.templates,
    tplEdit: settingsState.tplEdit,
    tplBusy: settingsState.tplBusy,
    // ★ 漏传这一行 = 挂起清理页签永远空白（2026-11-15 实测缺陷）：
    //   组件读的是 props.stale，只更新 settingsState 不会触发可见变化。
    stale: settingsState.stale,
  }), settingsPanelRoot);
}

/** The toolbar button. Plain function component; state lives in module scope
 *  so the component itself needs no hooks (this plugin has been bitten by
 *  hook-order issues when components are invoked directly). */
/** 设置入口：只显示图标（2026-11-13 用户裁定 q2=图标单独）。
 *
 *  图标选择：用户点名「类似问卷的图标」→ 复用卡片标题同一套候选
 *  （`TITLE_ICON_NAMES`），视觉上把「入口」和「问卷」绑成一件事。
 *  实测宿主 antdIcons 共 836 个，`FormOutlined`/`ProfileOutlined`/
 *  `CheckSquareOutlined` 均可用；缺任何图标时回落齿轮，最后才回落文字。
 *
 *  ★ 可发现性不能丢：纯图标必须带 title + aria-label，
 *    否则用户（以及读屏软件）不知道这个按钮是干什么的。
 */
function SettingsButton(props: { R: any; onOpen: () => void }): any {
  const { R, onOpen } = props;
  const antd = antdLib();
  const Button = antd && antd.Button;
  const LABEL = "问卷设置";
  const style = { fontSize: 12, padding: "2px 6px", height: 28 };
  const a11y = { title: LABEL, "aria-label": LABEL };

  // ── 图标：内联 SVG（boss 2026-11-15 需求 4 + 问卷选定）────────────
  // boss 从 6 个候选中选定「6 · 文档 file-text」（表单/文字语义）。
  // 尺寸口径（US-010 2026-11-23）：**对齐宿主「优化」按钮旁的文档图标**
  // ——16×16、strokeWidth 2（约 16px、线宽 2 的黑色描边文档形）。
  // 此前 12×12/1.75 与宿主图标并排时偏小偏细，观感不一致。
  // 保持 fill:none / stroke:currentColor / 无背景无阴影 / 颜色随文本。
  // 内联 path，不依赖外网。按钮 height:28 / padding 不动，点击热区不变。
  const QM_SVG_PROPS = {
    width: 16, height: 16, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
    strokeLinejoin: "round", "aria-hidden": "true", className: "qm-entry-icon",
    style: {
      display: "block", boxShadow: "none", background: "none",
      flex: "0 0 auto",
    },
  };
  const iconNode: any = R.createElement("svg", QM_SVG_PROPS, [
    R.createElement("path", { key: 1,
      d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }),
    R.createElement("polyline", { key: 2, points: "14 2 14 8 20 8" }),
    R.createElement("line", { key: 3, x1: 16, y1: 13, x2: 8, y2: 13 }),
    R.createElement("line", { key: 4, x1: 16, y1: 17, x2: 8, y2: 17 }),
    R.createElement("polyline", { key: 5, points: "10 9 9 9 8 9" }),
  ]);

  if (!iconNode) {
    // 宿主没给图标 → 保持原样文本按钮，绝不渲染空白按钮。
    if (Button) {
      return R.createElement(Button,
        { type: "text", size: "small", style, onClick: onOpen }, LABEL);
    }
    return R.createElement("button",
      { type: "button", className: "qm-set-btn", style, onClick: onOpen }, LABEL);
  }

  if (Button) {
    return R.createElement(Button, {
      type: "text", size: "small", style, onClick: onOpen,
      title: a11y.title, "aria-label": a11y["aria-label"],
    }, iconNode);
  }
  return R.createElement("button", {
    type: "button", className: "qm-set-btn", style, onClick: onOpen,
    title: a11y.title, "aria-label": a11y["aria-label"],
  }, iconNode);
}

// ── 设置页签定义（纯 UI，2026-11-04）──────────────────────────────
// 页签分组对齐插件「当前真实具备的能力」，不凭空发明设置项：
//   作答  ← 三模式(ai/recommend/manual) + 推荐徽章 + 未作答拦截 + 题级计时
//   分析  ← 模型胶囊 + 提示词模板 + 携带上下文 + 并行调用 + 单题超时
//   提示词 ← 内置/自定义模板 + 新增/编辑/删除入口
//   显示  ← 徽章样式 + 选项编号 + 题干兜底 + 历史卡折叠
//   诊断  ← 等待阈值 + 拦截记录 + bundle 指纹（只读）
/** Tabs are SCOPE-FIRST (2026-11-04 重排).
 *
 *  Why: the old layout was six feature tabs plus a scope switcher on top, and
 *  switching to "current session" greyed out most of the form.  That reads as
 *  "the settings are broken", not as "this item is global-only".
 *
 *  Now the SCOPE is the tab, so nothing is ever greyed out:
 *   当前会话 → the four session-overridable items (inherited values shown,
 *              editing creates an override for this chat)
 *   全局默认 → all sixteen configurable items (the defaults for every chat)
 *   提示词 / 诊断 → scope-independent pages
 */
const SETTINGS_TABS: Array<{ key: string; label: string; hint: string }> = [
  // 2026-11-23 架构重构（boss 裁定）：「会话模式 / 默认模式」两个页签合并。
  //
  // boss 原话：「不再采用会话模式或者默认模式，全部采用统一的配置，所有的
  // 会话都生效同一种配置……所有的设置参数，直接使用时间段这个策略来匹配」。
  //
  // 新结构（对齐定稿设计稿 demo/统一配置-时间策略-demo-v3.html）：
  //   ① 时间策略  —— 按时段匹配，命中即覆盖参数组 + 通知配置
  //   ② 运行参数  —— 内嵌分类：默认参数 / 问卷参数组 / 通知配置 / 模型 / 提示词
  //   ③ 问卷清理  —— 原样保留（挂起问卷处置，与本次重构无关）
  //
  // 旧页签映射（避免用户找不到原来设置项）：
  //   会话模式 + 默认模式 → 运行参数 › 默认参数
  //   全局配置            → 运行参数 › 模型（显示类/行为类项在此）
  //   提示词              → 运行参数 › 提示词
  //   时段调度            → 时间策略（从纯 UI 占位升级为真实生效）
  { key: "schedule", label: "时间策略", hint: "" },
  { key: "run", label: "运行参数", hint: "" },
  { key: "stale", label: "问卷清理", hint: "" },
];

/** 运行参数页签的内嵌分类。
 *
 *  boss 定稿：顶层只留 3 个页签，原来的 6 个收进「运行参数」内嵌分段，
 *  否则页签在窄屏要横向滚很久。
 *
 *  ## 2026-11-23 二次拆分（boss 反馈）
 *
 *  > 「模型页签，其中即包含了通知的内容，也包含了自定义api的内容，
 *  >   同时也包含了一些基本配置。这个需要做拆分」
 *
 *  起因是「模型」这个分类名不副实 —— 里面**一个模型相关条目都没有**，
 *  实际混装了四类东西：通知渠道、自定义 API 整卡、超时/阈值/拦截记录。
 *  拆分后每个分类只装同一性质的内容：
 *
 *    default          默认参数（答题参数：模式/模型/提示词/上下文/并行）
 *    param-sets       问卷参数组（命名库，供时间策略引用）
 *    notify-profiles  通知配置（命名库，供时间策略引用）
 *    custom-api       自定义 API 渠道（整卡：参数行/必传/预览/测试）
 *    behavior         行为参数（单题超时 / 等待阈值 / 拦截记录）
 *
 *  注意「模型」这个 key 已**废弃**：settingsState.runSub 若残留旧值
 *  "model"，会在下面归一为 "behavior"（见 subKey 归一逻辑），
 *  否则用户升级后会落在一个不存在的分类上看到空白。
 */
const RUN_SUBTABS: Array<{ key: string; label: string }> = [
  // 2026-11-26 boss：子代理并入默认参数，不再单列页签；label 精简省位
  { key: "default", label: "默认" },
  { key: "param-sets", label: "问卷参数" },
  { key: "notify-profiles", label: "通知配置" },
  { key: "custom-api", label: "自定义 API" },
  { key: "behavior", label: "行为参数" },
  { key: "prompt", label: "提示词" },
  // 2026-11-25 boss 需求 2：配置备份/恢复入口（外置目录，更新不丢）
  { key: "backup", label: "备份恢复" },
];

/** 已废弃的内嵌分类 key → 新 key。
 *
 *  `model` 是 2026-11-23 早先版本的混装分类，现已拆成
 *  notify-profiles + custom-api + behavior 三类。残留值必须归一，
 *  否则会落到不存在的分类上白屏（与 tab 归一同一个道理）。
 */
const RUN_SUB_ALIAS: Record<string, string> = {
  model: "behavior",
  // 2026-11-26：子代理页签已并入默认参数，残留旧值归一回 default（防升级后空白）
  subagent: "default",
  // 旧 label 值（若历史草稿里存的是中文）同样归一
  "问卷参数组": "param-sets",
};

/** Keys a per-session override may hold.
 *
 *  Deliberately just the four the user picked (driving mode + the three
 *  analysis inputs).  Badge / numbering / gate / timing are global behaviour
 *  choices; listing them twice is exactly what made the old layout confusing.
 */
// Session-scope keys — ONE list shared by the settings「当前会话」tab and the
// in-card controls.  Adding a key here makes it overridable per chat on both
// paths at once (2026-11-04 裁定乙：卡片上改任何一项都等于改本会话设置).
const SESSION_KEYS = ["mode", "model_id", "template_id", "with_context", "parallel"];

/** Which tabs contain at least one session-scoped setting.
 *
 *  「作答」「分析」both mix global and session items, so the scope switch
 *  applies there.  The rest are global-only (templates are a shared library;
 *  badge/numbering are display prefs) or read-only diagnostics — switching to
 *  "current session" on those would promise an override that cannot exist, so
 *  the scope is forced back to global and the switch is disabled.
 */
/** Which settings batches are actually WIRED to persistence.
 *
 *  batch 1 = 作答页签 5 项 (mode / show_recommend_badge / gate_unsaved /
 *            slow_question_sec / skip_mode) — real save → disk.
 *  When a later batch is wired, add it here; the badge and any wording that
 *  claims "not wired" should derive from this, never be hard-coded.
 */
const WIRED_BATCHES: number[] = [1];
const BATCH1_WIRED = WIRED_BATCHES.indexOf(1) !== -1;

/** Does this tab write a per-session override instead of the global defaults? */
const TAB_IS_SESSION = (tab: string): boolean => tab === "session";

/** 作用域标签：global = 全局默认，session = 仅当前会话，readonly = 只读信息。
 *  纯展示，点击不改变任何东西（本页签仍是 UI 预览）。 */
function setScopeTag(R: any, key: string, scope: string): any {
  // 2026-11-12 用户裁定：行内「全局 / 会话」作用域小标签全部去掉——信息冗余、
  // 视觉噪音；仅保留「只读」标签，提示该行不可编辑。
  if (scope !== "readonly") return null;
  return R.createElement("span", {
    className: "qm-set-scopetag qm-set-scopero", key,
    title: "只读信息",
  }, "只读");
}

/** 一个小行：左侧标签（+作用域标签） + 右侧控件。纯展示容器。 */
/** A row is locked when the active scope does not govern it.
 *
 *  Rule: a GLOBAL-only item is not editable while scope = session (there is no
 *  per-session version of it to edit).  A SESSION item stays editable under
 *  scale = global, because that is where its default value lives.
 *  Read-only rows are never editable either way.
 */
function setRowLocked(scope: string, itemScope: string): boolean {
  if (itemScope === "readonly") return true;
  return scope === "session" && itemScope === "global";
}

/** 「通知频道」设置行（2026-11-14，v3：下拉框 + 常驻测试入口与结果）。
 *
 *  ## 演进史（两次用户反馈都要记住，别再走回去）
 *
 *  v1：7 个频道纵向逐个列成行（各带状态点/原因/测试按钮）
 *      → 用户：「选项过多最终导致界面异常」——面板被撑变形。
 *
 *  v2：改成单行 `<select>`。**修过头了**：为了让行保持一行，我把测试按钮
 *      改成「只有未验证时才出现」，结果也放进只对当前选中项可见的内存提示。
 *      → 用户：「可见测试按钮和测试结果，但切换成下拉后这 2 个内容丢失了，
 *      无法查看测试和测试结果」。
 *
 *  v3（本版）：**下拉框 + 常驻测试区**，两个约束同时满足：
 *    · 选择器仍是单行 `<select>` —— 不因频道数量增加而变高；
 *    · 但「测试」按钮**始终显示**（只要选中项是可远程投递频道），
 *      因为测试不是一次性闸门，而是可反复使用的诊断动作
 *      （微信 context_token 会过期，必须能随时重测）；
 *    · 测试结果**常驻**在该行下方（成功/失败 + 时间），数据来自后端落盘的
 *      `notify_test_log.json`，刷新页面、换设备都能看到。
 *
 *  ## v4：按用户裁定去掉「测试历史」展开（2026-11-14）
 *  用户原话：「去掉测试历史，这块内容不需要」。
 *  → 只保留**最近一次**结果的常驻展示（成功/失败 + 时间），
 *    删掉「查看历史（N 条）」入口与历史列表。
 *    后端 `/notify/test-log` 仍保留（诊断价值），只是 UI 不再展示多条。
 */
function notifyChannelRow(
  R: any, scope: string, scene: "pc" | "bg", rowLabel: string,
): any {
  // 双场景（2026-11-19 boss 需求：通知不再固定单选）：
  //   pc 场景 = PC 端打开时（可选浏览器/微信/钉钉/飞书）
  //   bg 场景 = 后台运行时（页面不在，浏览器通知必然无效 → 无 browser 选项）
  // 后端按页面心跳自动选场景；这里只负责把两个场景的配置行都摆出来。
  const cfgKey = scene === "pc" ? "notify_channel_pc" : "notify_channel_bg";
  const list = settingsState.notifyChannels || [];
  const current = String(
    (scene === "pc" ? settingsState.pcCurrent : settingsState.bgCurrent) || "off",
  );
  // 读草稿优先（用户刚改还没保存时，下拉要停在新值上）。
  const picked = String(cfgValue(cfgKey, "off", "global") || current || "off");

  const find = (k: string) => list.filter((c: any) => String(c.channel) === k)[0];
  const cur = find(picked);

  // 选项文本把状态内联进去：不额外占行高。
  // 注意：**不要**把「待测试」写成「不可选」——它只是还没验证，仍可选中保存。
  // bg 场景过滤 browser：后台运行时浏览器通知无法送达（页面已不在）。
  const options = list
    .filter((c: any) => scene !== "bg" || String(c.channel) !== "browser")
    .map((c: any) => {
      const key = String(c.channel || "");
      const label = String(c.label || key);
      const ready = c.ready !== false;
      const verified = c.verified === true || key === "off";
      let suffix = "";
      if (!ready) suffix = "（不可用）";
      else if (!verified) suffix = "（待测试）";
      return { value: key, label: label + suffix, disabled: !ready };
    });
  if (!options.length) {
    options.push({ value: "off", label: "关闭", disabled: false });
  }

  const curReady = !cur || cur.ready !== false;
  const isRemote = picked !== "off" && picked !== "browser";
  const testing = settingsState.notifyTesting === picked;

  // 常驻结果：优先用后端最近一条（落盘，刷新仍在），退回本次会话内的即时提示。
  const lastTest = (cur && cur.last_test) || null;
  const liveMsg = settingsState.notifyMsg[picked] || "";

  //  不要套 `.qm-set-select` —— 该类带 `justify-content:flex-end` 与内边距，
  // 会让下拉框比同行的说明文字缩进 43px（真机实测 x=79 vs 标签 x=36）。
  // 直接放 `<select>`，由外层 flex 的左对齐统一决定位置。
  const top: any[] = [
    R.createElement("select", {
      key: "s", className: "qm-set-native",
      value: picked,
      "data-qm-notify-select": "1",
      "data-qm-notify-scene": scene,
      style: { flex: "0 0 auto" },
      onChange: (e: any) => {
        const v = e && e.target ? String(e.target.value) : "off";
        cfgEdit(cfgKey, v);
        // 切频道时顺手拉一次该频道的历史，保证切过去就能看到结果。
        void loadNotifyTestLog(v);
      },
    }, options.map((o: any, i: number) => R.createElement("option", {
      key: "o" + i, value: o.value, disabled: !!o.disabled,
    }, o.label))),
  ];

  // 「测试」按钮**始终显示**（可远程投递的频道）——修 v2「测试通过后按钮消失」
  // 的缺陷：token 过期时必须能随时重测。
  if (isRemote && curReady) {
    top.push(R.createElement("button", {
      key: "test", type: "button", disabled: testing,
      "data-qm-notify-test": picked,
      onClick: (e: any) => {
        if (e && e.stopPropagation) e.stopPropagation();
        void notifyTest(picked);
      },
      style: {
        marginLeft: 8, padding: "2px 10px", fontSize: 12,
        border: "1px solid #d9d9d9", borderRadius: 4,
        background: "#fff", cursor: testing ? "default" : "pointer",
        whiteSpace: "nowrap",
      },
    }, testing ? "发送中…" : "测试"));
  }
  // 只读状态说明（不可用原因 / 待测试），紧跟在控件右侧同一行。
  //
  // ★ 2026-11-17（boss：「使用明确的报错来显示」）：
  //   原来一律用 #bfbfbf / 11px 的弱灰字。但「不可用」分两种性质，混在一起
  //   会误导用户：
  //     · reason_code=missing_agent_id / agent_not_found → **调用方配置错误**，
  //       是必须让用户看见并去修的硬错误（红字）
  //     · channel_disabled / missing_credentials → 宿主设置里的正常状态说明
  //       （灰字即可，用户可能只是还没配）
  //   `reason_code` 由后端给出（前端不再靠中文文案猜），见 plugin.py
  //   _notify_channel_state。
  if (cur && cur.ready === false && cur.reason) {
    const hardErr = cur.reason_code === "missing_agent_id"
      || cur.reason_code === "agent_not_found";
    top.push(R.createElement("span", {
      key: "rs",
      "data-qm-notify-reason": cur.reason_code || "",
      style: hardErr
        ? { marginLeft: 8, color: "var(--app-danger,#d93025)", fontSize: 12, fontWeight: 600 }
        : { marginLeft: 8, color: "#bfbfbf", fontSize: 11 },
    }, cur.reason));
  }
  //  2026-11-14 用户裁定（第 5 轮 UI 调整）：
  //   「将测试结果，和测试记录在一起，而不是分为 2 个展示，这样也能省一些空间」
  //
  // 原来这里有一个独立的状态标签（未测试 / 已通过测试 / 上次失败），紧接着
  // 后面又跟一段「✓ 上次测试成功…」「✗ 微信会话凭证已过期…」——两者讲的是
  // 同一件事，等于把同一信息显示两遍，还各占一段横向空间。
  // 现在只保留**结果文案**（它信息更全：状态 + 原因 + 时间），状态词并入
  // 文案前缀（✓ / ✗），不再单独渲染状态标签。
  //
  // 语义未丢失：`data-qm-notify-verified` 挪到结果节点上（见下），
  // 断言与取样逻辑照旧可用。

  // ── 常驻测试结果：**并入测试那一行**（2026-11-14 用户裁定）──────────
  //
  // 用户原话：「测试信息放到测试这一行」。上一版它是独立 div、独占一行并
  // 跨满整行宽度（截图里那行红字）。现在改为同行内的 span：
  //   下拉框 · 测试 · 状态标签 · 结果文案
  // 用 `flex:1 1 240px` 让它占据剩余宽度并在必要时折行，这样既在同一行，
  // 又不会把下拉框挤走。
  // 结果/状态合一：一段文案同时承担「是否通过 + 原因 + 时间」。
  //   未测试            → 「未测试」（黄色，提示先点「测试」）
  //   成功              → 「✓ 上次测试成功（<note>） · <时间>」
  //   失败              → 「✗ 微信会话凭证已过期… · <时间>」
  // 只有「确实没测过」才显示「未测试」，此时最后一笔信息就是它的真实状态。
  const verifiedFlag = !!(cur && cur.verified === true);
  const showLast = lastTest || liveMsg;
  const hasLive = !!liveMsg;
  if (showLast || (isRemote && curReady && !testing)) {
    const okFlag = lastTest
      ? lastTest.delivered === true
      : (hasLive ? liveMsg.indexOf("✓") === 0 : false);
    let txt: string;
    if (hasLive) {
      txt = liveMsg;                    // 刚测完的即时结果（含失败原因）
    } else if (lastTest) {
      txt = okFlag
        ? "✓ 上次测试成功" + (lastTest.note ? "（" + lastTest.note + "）" : "")
        : "✗ " + (lastTest.error || lastTest.note || "上次测试失败");
    } else {
      txt = "未测试";                    // 从未测过
    }
    const when = lastTest && lastTest.at_text ? "  ·  " + lastTest.at_text : "";
    // 颜色：失败红、成功绿、未测试黄。
    const color = !showLast ? "#faad14" : (okFlag ? "#52c41a" : "#ff4d4f");
    top.push(R.createElement("span", {
      key: "res",
      "data-qm-notify-result": !showLast ? "none" : (okFlag ? "ok" : "fail"),
      // 状态锚点保留（原先挂在独立标签上，断言/取样依赖它）。
      "data-qm-notify-verified": (!showLast ? "0" : (okFlag ? "1" : (verifiedFlag ? "1" : "0"))),
      style: {
        flex: "1 1 240px", minWidth: 0, fontSize: 11, lineHeight: "16px", color,
        // 允许在任意位置断行：失败原因里有很长的中文句子与 URL 形态内容，
        // 不让它撑破容器（也不要 pre-wrap，那会拒绝折行）。
        whiteSpace: "normal", overflowWrap: "anywhere", wordBreak: "break-word",
      },
    }, txt + when));
  }

  return setRow(
    R, scene === "pc" ? "e5pc" : "e5bg", rowLabel,
    R.createElement("div", {
      key: "nc",
      // 2026-11-14 用户裁定（第 4 轮 UI 调整）：
      //   「下拉框应该左对齐，然后测试信息放到测试这一行」
      //
      // 上一版把「控件行」和「结果行」拆成上下两块，结果就独占一行并顶到
      // 边距上（截图里那行红字跨满整行）。现在全部收进**同一行**：
      //   下拉框 · 测试按钮 · 状态标签 · 结果文案
      // 空间不够时只让「结果文案」折行（flex-wrap），下拉框与按钮永远排在最左。
      //
      //  不要再包 `qm-set-select`（它带 justify-content:flex-end + 内边距），
      // 那正是上一版下拉框比说明文字缩进 43px 的原因（真机实测 x=79 vs 36）。
      style: {
        display: "flex", alignItems: "center", flexWrap: "wrap",
        justifyContent: "flex-start", gap: "6px 8px", width: "100%", minWidth: 0,
      },
    }, top),
    scene === "pc"
      ? "PC 端打开问卷时提醒一次（仅人工模式）。后台场景自动改走下一行配置。"
      : "页面已关闭或切后台时提醒一次（仅人工模式）。无浏览器选项：页面不在，浏览器通知必然无效。",
    "global", scope, false, true,
  );
}

function setRow(
  R: any, key: string, label: string, control: any, note?: string, scope?: string,
  activeScope?: string, wide?: boolean, block?: boolean,
): any {
  const itemScope = scope || "global";
  const locked = setRowLocked(activeScope || "global", itemScope);
  const labelKids: any[] = [
    R.createElement("span", { className: "qm-set-rowtitle", key: "t" }, [
      R.createElement("span", { key: "tt" }, label),
      setScopeTag(R, "sc", itemScope),
      locked && itemScope === "global"
        ? R.createElement("span", {
            className: "qm-set-lockhint", key: "lk",
            title: "该项只有全局设置，当前处于「当前会话」作用域",
          }, "仅全局")
        : null,
    ]),
    note ? R.createElement("span", { className: "qm-set-rownote", key: "n" }, note) : null,
  ];
  const kids: any[] = [
    R.createElement("div", { className: "qm-set-rowlabel", key: "l" }, labelKids),
    R.createElement("div", {
      className: "qm-set-rowctl" + (wide ? " qm-set-rowctlwide" : ""), key: "c",
    }, control),
  ];
  return R.createElement("div", {
    className: "qm-set-row" + (locked ? " qm-set-rowlocked" : "")
      + (block ? " qm-set-rowblock" : ""),
    key,
    "data-qm-locked": locked ? "1" : "0",
    "data-qm-rowblock": block ? "1" : "0",
  }, kids);
}

/** 分段按钮组：用来自绘「互斥选项」，不依赖宿主的 Segmented/Radio。 */
/** Three small controls, now CONTROLLED.
 *
 *  They used to be decoration (no click handler at all), which is why wiring
 *  them up later would have looked "done" while doing nothing.  Each takes the
 *  current value plus an `onPick`; when `onPick` is absent the control renders
 *  read-only (locked rows pass nothing).
 *
 *  2026-11-12 用户裁定：覆盖标记圆点整体移除；「已选中」由 qm-set-segon
 *  高亮表达（与右上角作用域选择器同一视觉语言）。
 */
function setSeg(
  R: any, key: string, items: string[], active: string,
  onPick?: (v: string) => void,
): any {
  return R.createElement("div", { className: "qm-set-seg", key },
    items.map((it, i) => R.createElement("button", {
      key: "s" + i, type: "button",
      "data-qm-val": it,
      disabled: !onPick,
      className: "qm-set-segbtn" + (it === active ? " qm-set-segon" : "")
        + (onPick ? "" : " qm-set-ctrldis"),
      onClick: () => { if (onPick) onPick(it); },
    }, [
      R.createElement("span", { key: "t" }, it),
    ])));
}

function setSwitch(
  R: any, key: string, on: boolean,
  onPick?: (v: boolean) => void,
): any {
  return R.createElement("div", {
    key,
    className: "qm-set-switch" + (on ? " qm-set-switch-on" : "")
      + (onPick ? "" : " qm-set-ctrldis"),
    "data-qm-on": on ? "1" : "0",
    role: "switch",
    // Self-drawn switch: without these the a11y tree reports an unchecked
    // switch regardless of the real state (observed in a real browser).
    "aria-checked": on ? "true" : "false",
    "aria-disabled": onPick ? "false" : "true",
    tabIndex: onPick ? 0 : -1,
    onClick: () => { if (onPick) onPick(!on); },
    onKeyDown: (e: any) => {
      if (!onPick) return;
      const k = e && e.key;
      if (k === " " || k === "Enter") { e.preventDefault(); onPick(!on); }
    },
  }, [
    R.createElement("span", { key: "k", className: "qm-set-knob" }),
  ]);
}

/** Select — antd's Select is optional at runtime, so this renders a real
 *  <select> when the host provides nothing.  (Kept self-drawn deliberately:
 *  the host does not inject every antd component name.) */
function setSelect(
  R: any, key: string, text: string,
  options?: any[], onPick?: (v: string) => void,
): any {
  if (options && options.length && onPick) {
    // 选项可以是字符串，也可以是 { value, label }：模板下拉里 value 是模板 id，
    // label 是人类可读的名称——只显示 id（builtin-default）用户无法分辨。
    const norm = options.map((o: any, i: number) => {
      if (o && typeof o === "object") {
        return { value: String(o.value), label: String(o.label || o.value) };
      }
      return { value: String(o), label: String(o) };
    });
    return R.createElement("div", { className: "qm-set-select" + " qm-set-selectlive", key }, [
      R.createElement("select", {
        key: "s", className: "qm-set-native",
        value: text,
        onChange: (e: any) => onPick(e && e.target ? e.target.value : ""),
      }, norm.map((o, i) => R.createElement("option", { key: "o" + i, value: o.value }, o.label))),
    ]);
  }
  return R.createElement("div", { className: "qm-set-select", key }, [
    R.createElement("span", { key: "t", className: "qm-set-selecttext" }, text),
    R.createElement("span", { key: "a", className: "qm-set-selectarrow" }, "▾"),
  ]);
}

/** Two linked dropdowns: provider on the left, that provider's models on the right.
 *
 *  Why not one long list: with 7 providers and 33 models a flat dropdown makes
 *  you scan everything, and two providers can offer the same model NAME
 *  (`deepseek-v4-flash` exists under both sensenova and sensenova-new) so the
 *  name alone cannot identify a choice.  Picking a provider narrows the second
 *  list; the stored value stays the unambiguous `provider:model`.
 *
 *  Neither <select> is disabled: the model list simply follows the provider.
 *  空值（未配置）时服务端自动解析当前会话的对话模型。
 */
function setModelPicker(
  R: any, key: string, value: string,
  groups: ProviderGroup[],
  onPick?: (v: string) => void,
): any {
  const parsed = splitModelId(value);
  const ids = groups.map((g) => g.id);
  // A stored provider that no longer exists falls back to "跟随当前对话模型"
  // rather than silently showing a provider that has no entry in the list.
  const curProvider = ids.indexOf(parsed.provider) >= 0 ? parsed.provider : "";
  const curModels = curProvider
    ? (groups.filter((g) => g.id === curProvider)[0] || { models: [] }).models
    : [];
  const curModel = curModels.indexOf(parsed.model) >= 0 ? parsed.model : "";

  const emit = (pid: string, model: string) => {
    if (!onPick) return;
    onPick(pid ? pid + ":" + model : "");
  };

  const providerSel = R.createElement("select", {
    key: "p", className: "qm-set-native qm-set-nativep",
    "data-qm-provider": "1",
    value: curProvider,
    disabled: !onPick,
    title: "厂商",
    onChange: (e: any) => {
      const pid = e && e.target ? e.target.value : "";
      const list = pid
        ? (groups.filter((g) => g.id === pid)[0] || { models: [] }).models
        : [];
      // Picking a provider auto-selects its first model: leaving the model blank
      // while a provider is chosen would store `provider:` and resolve to
      // nothing, which reads as "the setting was lost".
      emit(pid, pid ? (list[0] || "") : "");
    },
  // 2026-11-04 用户裁定：删除「跟随当前对话模型」这个可选项。
  // model_id 为空时（服务端会自动解析当前会话模型），厂商下拉不选中任何项，
  // 显示「未配置」占位；用户一旦选了厂商即显式指定模型。
  }, [R.createElement("option", { key: "g0", value: "", disabled: true }, "未配置")]
    .concat(groups.map((g, i) =>
      R.createElement("option", { key: "g" + i, value: g.id },
        g.name === g.id ? g.id : g.name + "（" + g.models.length + "）"))));

  const modelSel = R.createElement("select", {
    key: "m", className: "qm-set-native qm-set-nativem",
    "data-qm-model": "1",
    value: curModel,
    disabled: !onPick || !curProvider,
    title: curProvider ? "选择模型" : "先选厂商",
    onChange: (e: any) => {
      const model = e && e.target ? e.target.value : "";
      emit(curProvider, model);
    },
  }, curProvider
    ? curModels.map((m, i) =>
        R.createElement("option", { key: "m" + i, value: m }, m))
    : [R.createElement("option", { key: "m0", value: "" }, "—")]);

  return R.createElement("div", { className: "qm-set-select qm-set-selectlive qm-set-modelpick", key }, [
    providerSel,
    R.createElement("span", { key: "sep", className: "qm-set-picksep" }, "›"),
    modelSel,
  ]);
}

/** 「会话」页签：只列「设了会话级配置」的会话 — 会话 id + 所属智能体两列。
 *
 *  Empty state is the normal state right now: the settings UI is still a pure
 *  preview and never writes an override, so nothing has been stored yet.
 */
function sessionsPane(R: any, data: { items: any[]; count: number; ok: boolean } | null): any {
  const rows = (data && data.items) || [];
  const head = R.createElement("div", { className: "qm-set-sesshead", key: "h" }, [
    R.createElement("span", { className: "qm-set-sesscol1", key: "c1" }, "会话 id"),
    R.createElement("span", { className: "qm-set-sesscol2", key: "c2" }, "智能体"),
  ]);

  if (!rows.length) {
    const msg = data && data.ok === false
      ? "读取会话级配置失败（后端暂不可达）"
      : "暂无会话级配置";
    return [
      head,
      R.createElement("div", {
        className: "qm-set-sessempty", key: "e", "data-qm-sess-empty": "1",
      }, msg),
      R.createElement("div", { className: "qm-set-sessnote", key: "n" },
        "只有显式设置过会话级配置的会话才会出现在这里；未出现的会话都沿用全局默认值。"),
    ];
  }

  const items = rows.map((r, i) => R.createElement("div", {
    className: "qm-set-sessrow", key: "r" + i,
    "data-qm-sess-id": r.chat_id || "",
  }, [
    R.createElement("div", { className: "qm-set-sesscol1", key: "c1" }, [
      R.createElement("div", { className: "qm-set-sessid", key: "s" },
        r.session_id || "（无 session_id）"),
      R.createElement("div", {
        className: "qm-set-sessuuid", key: "u", title: "chat UUID（唯一标识）",
      }, r.chat_id || ""),
      r.missing
        ? R.createElement("div", { className: "qm-set-sessgone", key: "g" },
            "会话已不存在，配置仍保留")
        : null,
    ]),
    R.createElement("div", { className: "qm-set-sesscol2", key: "c2" },
      r.agent_name || r.agent_id || "（未知）"),
  ]));

  return [
    head,
    R.createElement("div", { className: "qm-set-sesslist", key: "l" }, items),
    R.createElement("div", { className: "qm-set-sessnote", key: "n" },
      "共 " + rows.length + " 个会话设置了会话级配置。"),
  ];
}

// ── 时段调度 · 纯 UI 演示状态（US-007）────────────────────────────
// 本版只做界面展示：增/删/改只作用于这份**模块级演示数据**，不写 prefs、
// 不调用后端、不影响任何现有配置项。设置面板整体是「模块级状态 +
// settingsRenderPanel 整树重绘」的无 hooks 写法（见 stale 页签同款做法），
// 故这里的演示状态也放模块级，等价于「本页签组件内部的本地 state」。
type SchedDemoItem = {
  name: string;   // 时段名称
  start: string;  // 起始时间 HH:mm（支持跨零点，如 22:00 → 06:00）
  end: string;    // 结束时间 HH:mm
  mode: string;   // 答题方式：ai / recommend / manual
  chPc: string;   // PC 端通知渠道（"" = 跟随全局）
  chBg: string;   // 后台通知渠道（"" = 跟随全局）
};
// 初始两组示例数据（demo v5 形态）；每次进入本页签都从这份当前值渲染。
const schedDemoSeed = (): SchedDemoItem[] => [
  { name: "工作时段", start: "09:00", end: "18:00", mode: "ai", chPc: "", chBg: "" },
  { name: "夜间值守", start: "22:00", end: "06:00", mode: "manual", chPc: "", chBg: "" },
];
let schedDemoItems: SchedDemoItem[] = schedDemoSeed();

// ── 自定义 API 渠道 · 参数行（US-020，2026-11-23）──────────────────
//
// 从「纯 UI 演示」升级为真实配置：值来自后端 prefs，改动写回后端。
// boss 需求原文：「允许通过新增行的方式自定义参数，自定义参数除了系统提供
// 的 title 和 content 之外，其他类型的参数由用户自定义添加……当前的方式中，
// 用户不知道哪些是属于必传项，是否符合大部分的 API 请求以及参数要求」。
type ApiParamRow = { key: string; value: string; required: boolean };

type ApiDemoState = {
  enabled: boolean;   // 启用开关
  url: string;        // 请求地址（URL）
  method: string;     // post_json / get_query
  tokenPos: string;   // bearer / query / none
  token: string;      // Token（密码框，空串 = 未设置，后端回显打码串）
  tokenSet: boolean;  // 后端是否已存有 token（打码回显时置 true）
  mode: string;       // basic / advanced
  params: ApiParamRow[];   // 基础模式参数行
  bodyTpl: string;    // 高级模式 body 模板
};

// 默认空状态。**不预填演示 URL/Token**：预填会让用户误以为已配好，
// 也可能把示例值误发到 example.com。
let apiDemo: ApiDemoState = {
  enabled: false,
  url: "",
  method: "post_json",
  tokenPos: "none",
  token: "",
  tokenSet: false,
  mode: "basic",
  params: [],
  bodyTpl: "",
};
// 最近一次测试结果（仅本次面板生命周期内保留；历史在 /notify/test-log）
let apiTestResult: { ok: boolean; text: string } | null = null;

/** 把当前参数行数组推进设置草稿（由页面「保存」统一提交）。
 *
 *  为什么单独一个函数：参数行的五个改动点（改名/改值/改必填/增行/删行）
 *  都必须落到同一处，漏一个就会出现「改了但保存后丢失」。集中成一处后
 *  新增改动点只要记得调它即可，比在五处各写一遍更容易守。
 */
function apiSyncParamsDraft(): void {
  try {
    cfgEdit("custom_api_params", apiDemo.params.map((r) => ({
      key: String(r.key || ""),
      value: String(r.value || ""),
      required: !!r.required,
    })));
  } catch (_) { /* settings 面板未就绪 */ }
}

/** 从后端 prefs 同步自定义 API 的配置到本地草稿。
 *
 *  ★ 2026-11-23 修复「GET 切了保存又变回 POST」：
 *
 *    根因不是后端（实测 `_coerce_setting('custom_api_method','get_query')`
 *    返回 True、`sanitize_settings` 也如实保留），而是**重灌时机**：
 *    `loadGlobalCfg()` 在保存成功后被再次调用（cfgSave 尾部
 *    `if (!isSession) void loadGlobalCfg()`），它会拿后端返回的 prefs
 *    整体覆盖 `apiDemo`。若那一刻后端的 prefs 里还没有这个键（首次保存前、
 *    或该键被别处清掉），`String(cfg.custom_api_method || "post_json")`
 *    就会把用户刚选的 `get_query` 兜回 `post_json` —— 界面上看起来就是
 *    「切了 GET，一保存又变回 POST」。
 *
 *    两条修法：
 *      ① 兜底值不再写死 `post_json`：只有**键真的缺失**时才用默认，
 *         且用 `??` 而非 `||`（`||` 会把合法空串也当缺失）。
 *      ② 重灌时**保留草稿里尚未保存的改动**（draft 优先），
 *         不能让一次后端回读吃掉用户正在编辑的内容。
 */
function apiDemoFromCfg(cfg: any): void {
  if (!cfg || typeof cfg !== "object") return;
  const pick = (key: string, fallback: string): string => {
    // 草稿里已改过的键优先——保存后的回读不得覆盖用户刚做的选择
    if (key in settingsState.draft) return String(settingsState.draft[key]);
    const v = cfg[key];
    // `??` 而非 `||`：空串是「显式设为空」，不该当成缺失回落到默认
    return v === undefined || v === null ? fallback : String(v);
  };
  apiDemo.enabled = (() => {
    if ("custom_api_enabled" in settingsState.draft) {
      return !!settingsState.draft["custom_api_enabled"];
    }
    return !!cfg.custom_api_enabled;
  })();
  apiDemo.url = pick("custom_api_url", "");
  apiDemo.method = pick("custom_api_method", "post_json");
  apiDemo.tokenPos = pick("custom_api_token_pos", "none");
  apiDemo.mode = pick("custom_api_mode", "basic");
  apiDemo.bodyTpl = pick("custom_api_body", "");
  // 后端把真实 token 换成 8 星掩码 + custom_api_token_set；草稿里保存的
  // 是「用户新输入的明文」或空串（空串 = 不修改，沿用后端已存值）。
  apiDemo.token = "";
  apiDemo.tokenSet = !!cfg.custom_api_token_set;
  // 参数行同理：草稿里有就用草稿（用户可能刚增删过行）
  const draftRows = settingsState.draft["custom_api_params"];
  const rows = Array.isArray(draftRows) ? draftRows
    : (Array.isArray(cfg.custom_api_params) ? cfg.custom_api_params : []);
  apiDemo.params = rows
    .filter((r: any) => r && typeof r === "object")
    .map((r: any) => ({
      key: String(r.key || ""),
      value: String(r.value || ""),
      required: !!r.required,
    }));
}

/** 自定义 API 的必传缺失清单（与后端 _custom_api_required_missing 同口径）。 */
function apiMissingItems(): string[] {
  const missing: string[] = [];
  if (!String(apiDemo.url || "").trim()) missing.push("请求地址");
  if (apiDemo.mode === "advanced") {
    if (!String(apiDemo.bodyTpl || "").trim()) missing.push("body 模板");
  } else {
    apiDemo.params.forEach((r) => {
      if (r.required && !String(r.value || "").trim()) {
        missing.push(String(r.key || "").trim() || "未命名参数");
      }
    });
  }
  return missing;
}

/** 参数名重复的行号集合（重复行整行报错，与后端「重复键整行拒绝」一致）。 */
function apiDupKeys(): Set<number> {
  const seen: Record<string, number> = {};
  const dup = new Set<number>();
  apiDemo.params.forEach((r, i) => {
    const k = String(r.key || "").trim();
    if (!k) return;
    if (seen[k] !== undefined) {
      dup.add(i);
      dup.add(seen[k]);
    } else {
      seen[k] = i;
    }
  });
  return dup;
}

/** 参数名是否合法（与后端正则 ^[A-Za-z_][A-Za-z0-9_.\-]*$ 同源）。 */
function apiKeyValid(k: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.\-]*$/.test(k);
}

/** 占位符插值（前端预览用；真实发送时后端会再算一次）。 */
function apiFill(text: string, values: Record<string, string>): string {
  let out = String(text || "");
  ["title", "content", "count", "stamp", "token"].forEach((n) => {
    out = out.split("{{" + n + "}}").join(values[n] || "");
  });
  return out;
}

/** 预览用的示例值：让用户看到「发出去长什么样」，而不是占位符本身。 */
const API_PREVIEW_VALUES: Record<string, string> = {
  title: "（问卷标题）",
  content: "「（问卷标题）」有 3 道题等你作答",
  count: "3",
  stamp: "来自智能体-2026-01-01 00:00:00",
  token: apiDemo.tokenSet || apiDemo.token ? "（已设置的 Token）" : "（未设置 Token）",
};

// ══════════════════════════════════════════════════════════════════
// 设置行注册表（US-023，2026-11-23）
// ══════════════════════════════════════════════════════════════════
//
// ## 为什么要有这张表
//
// boss 原话：「当前的插件设置面板，大量的内容都是重复，面板内容比较重复」。
// 实测确认：设置面板主体 `settingsTabBody` 单函数 932 行，其中「答题模式 /
// 默认模型 / 提示词模板 / 携带上下文 / 并行分析各题」这 5 个概念，在
// 「会话模式」页和「默认模式」页**各写了一份渲染代码**——同一语义画两遍。
//
// 后果不是「代码不好看」，而是**改一处必须记得改另一处**，漏一处就出现
// 「两个页签行为不一致」。本仓历史上已发生过同类问题（页签数据错层）。
//
// ## 设计原则（本轮严格自我约束）
//
// 1. **零存储改动**：不新增任何 prefs 键、不改生效值解析、不动后端。
//    boss 裁定：「先只做第一步：拆行定义表 + 渲染器（零存储改动，消重复代码）」。
// 2. **行为完全等价**：重构前后每个页签渲染出的 DOM 结构、data 属性、
//    控件类型、文案必须逐一相同。任何「顺手优化文案/顺序」都禁止
//    （本仓教训：把参考值当改动授权会导致视觉回归）。
// 3. **只收拢「结构」不收拢「差异」**：两页之间确实存在的差异
//    （行 id、itemScope、开关 key、模型行说明、读值作用域）必须作为
//    参数显式保留，不允许为了「统一」而抹平。
//
// ## 两页的真实差异（逐项核对源码得出，不是推测）
//
//   概念      | 会话页                            | 默认页
//   ----------|-----------------------------------|--------------------------------
//   答题模式  | id=s1, label=答题模式, scope=session| id=a1, label=默认答题模式, both
//   默认模型  | id=s2, itemScope=session          | id=b1, itemScope=both, wide=true
//   提示词    | id=s3, 值=模板id 或首项           | id=b2, 值=模板id 或首项
//   携带上下文| id=s4, 开关key=s4sw, session      | id=b3, 开关key=s3, both
//   并行分析  | id=s5, 开关key=s5sw, session      | id=b4, 开关key=s4, global
//   模型说明  | 三态动态文案（含 cfgExplicitEmpty）| 固定「自动读取当前对话模型…」
//
// 注意「携带上下文/并行分析」的 itemScope 两页不同（session vs both/global），
// 这不是笔误——它决定该行在会话作用域下是否显示「仅全局」锁提示。
// 重构必须原样保留，否则会改变现有界面的锁提示行为。

/** 行定义：一个设置项在界面上的完整描述（不含具体值）。 */
type SettingRowDef = {
  id: string;
  label: string;
  kind: "seg" | "model" | "select" | "switch";
  cfgKey: string;
  /** 读值作用域：决定 cfgValue(key, fallback, scope) 的第三参 */
  readScope: "session" | "global";
  /** 行的作用域标记（setRow 第 6 参）：session / global / both */
  itemScope: string;
  note: string;
  wide?: boolean;
  /** 开关控件的内部 key（两页原值不同，保留以免改变 DOM） */
  switchKey?: string;
  /** 仅当 mode !== "recommend" 时渲染（「只用推荐」下 4 项分析设置无意义） */
  hideWhenRecommend?: boolean;
  /** seg 选项标签（映射到存储值由调用方提供的表完成） */
  segItems?: string[];
  /** 与下一行合并成一行两列（2026-11-24 boss 需求 5：默认参数页的
   *  「携带上下文 / 并行分析各题」两个开关并排，压低面板高度）。
   *  仅当**相邻两行都为 true** 时生效；移动端 640px 以下自动回落单列。 */
  pair?: boolean;
};

/**
 * 构造「答题模式 + 分析四项」这 5 行。
 *
 * 以前这 5 行在 session 与 default 两个分支里各写一遍（约 60 行 × 2），
 * 现在只有这一处；两页所有差异通过参数显式表达。
 */
function buildModeRows(opts: {
  ids: { mode: string; model: string; tpl: string; ctx: string; parallel: string };
  readScope: "session" | "global";
  itemScope: { mode: string; model: string; tpl: string; ctx: string; parallel: string };
  modeLabel: string;
  modelNote: string;
  switchKeys: { ctx: string; parallel: string };
  modelWide?: boolean;
  /** true = 「携带上下文」「并行分析各题」两个开关合并为一行两列（需求 5） */
  pairSwitches?: boolean;
}): SettingRowDef[] {
  return [
    {
      id: opts.ids.mode,
      label: opts.modeLabel,
      kind: "seg",
      cfgKey: "mode",
      readScope: opts.readScope,
      itemScope: opts.itemScope.mode,
      note: "本会话的问卷默认用哪种方式推进",
      segItems: ["自动分析", "只用推荐", "人工"],
    },
    {
      id: opts.ids.model,
      label: "默认模型",
      kind: "model",
      cfgKey: "model_id",
      readScope: opts.readScope,
      itemScope: opts.itemScope.model,
      note: opts.modelNote,
      wide: opts.modelWide,
      hideWhenRecommend: true,
    },
    {
      id: opts.ids.tpl,
      label: "提示词模板",
      kind: "select",
      cfgKey: "template_id",
      readScope: opts.readScope,
      itemScope: opts.itemScope.tpl,
      note: "自动分析模式下将调用提示词并自动分析",
      hideWhenRecommend: true,
    },
    {
      id: opts.ids.ctx,
      label: "携带上下文",
      kind: "switch",
      cfgKey: "with_context",
      readScope: opts.readScope,
      itemScope: opts.itemScope.ctx,
      note: "附带上次决策与会话历史",
      switchKey: opts.switchKeys.ctx,
      hideWhenRecommend: true,
      pair: !!opts.pairSwitches,
    },
    {
      id: opts.ids.parallel,
      label: "并行分析各题",
      kind: "switch",
      cfgKey: "parallel",
      readScope: opts.readScope,
      itemScope: opts.itemScope.parallel,
      note: "逐题并发调用模型，更快，但更耗额度。",
      switchKey: opts.switchKeys.parallel,
      hideWhenRecommend: true,
      pair: !!opts.pairSwitches,
    },
  ];
}

/** 会话页的 5 行定义（原 s1..s5，读会话作用域）。 */
const MODE_ROWS_SESSION = buildModeRows({
  ids: { mode: "s1", model: "s2", tpl: "s3", ctx: "s4", parallel: "s5" },
  readScope: "session",
  itemScope: { mode: "session", model: "session", tpl: "session", ctx: "session", parallel: "session" },
  modeLabel: "答题模式",
  // 模型行说明是动态的（三态来源），这里放占位，渲染时由 renderSettingRow 覆盖
  modelNote: "",
  switchKeys: { ctx: "s4sw", parallel: "s5sw" },
});

/** 默认页的 5 行定义（原 a1/b1..b4，读全局作用域）。 */
const MODE_ROWS_DEFAULT = buildModeRows({
  ids: { mode: "a1", model: "b1", tpl: "b2", ctx: "b3", parallel: "b4" },
  readScope: "global",
  itemScope: { mode: "both", model: "both", tpl: "both", ctx: "both", parallel: "global" },
  modeLabel: "默认答题模式",
  modelNote: "自动读取当前对话模型；改动即自动切换",
  switchKeys: { ctx: "s3", parallel: "s4" },
  modelWide: true,
  pairSwitches: true,
});

/** 一行设置值的读取（供渲染器使用）。 */
function rowValue(def: SettingRowDef, fallback: any): any {
  // 会话页读会话作用域（cfgValue 第二参 fallback、第三参 scope）
  return cfgValue(def.cfgKey, fallback, def.readScope);
}

/**
 * 单行渲染器：把一条 SettingRowDef 画成界面。
 *
 * 这里集中处理所有 kind，两页共用。行为与原实现逐项等价：
 *   seg    → setSeg + MODE_LABEL/MODE_BY_LABEL 映射
 *   model  → setModelPicker（会话页用动态三态说明，默认页用固定说明）
 *   select → 有模板用真下拉，无模板降级为静态文案「默认六步思维链」
 *   switch → setSwitch，onPick 写草稿
 */
function renderSettingRow(
  R: any, def: SettingRowDef, ctx: {
    scope: string;
    modeLabel: Record<string, string>;
    modeByLabel: Record<string, string>;
    groups: ProviderGroup[];
    tplChoices: any[];
    tplOpts: string[];
    explicitEmptyModel: boolean;
    edit: (k: string, v: any) => void;
  },
): any {
  const v = rowValue(def, def.cfgKey === "mode" ? "manual" : (def.kind === "switch" ? false : ""));
  let control: any;

  if (def.kind === "seg") {
    control = setSeg(R, "g1", def.segItems || [],
      ctx.modeLabel[String(v || "manual")] || "人工",
      (lb: string) => ctx.edit(def.cfgKey, ctx.modeByLabel[lb] || "manual"));
  } else if (def.kind === "model") {
    control = setModelPicker(R, "sel2", String(v || ""), ctx.groups,
      (val: string) => ctx.edit(def.cfgKey, val));
  } else if (def.kind === "select") {
    if (ctx.tplChoices.length) {
      // 会话页与默认页的「当前值」表达式略有不同（默认页多了 || 首项），
      // 但对用户可见结果相同：都保证下拉停在一个真实存在的选项上。
      const cur = String(v || "") || (ctx.tplChoices[0] && ctx.tplChoices[0].value) || "";
      control = setSelect(R, "sel3", cur, ctx.tplChoices,
        (val: string) => ctx.edit(def.cfgKey, val));
    } else {
      control = setSelect(R, "sel3", "默认六步思维链");
    }
  } else {
    control = setSwitch(R, def.switchKey || (def.id + "sw"), !!v,
      (nv: boolean) => ctx.edit(def.cfgKey, nv));
  }

  // 说明文字：模型行的三态说明只在会话页生效（默认页走固定文案）
  let note = def.note;
  if (def.kind === "model" && def.readScope === "session") {
    note = ctx.explicitEmptyModel
      ? "已显式设为空（本会话不指定模型）"
      : "自动读取当前对话模型；改动即自动切换";
  }
  if (def.kind === "select" && !ctx.tplChoices.length) {
    note = "模板库未加载，暂不可选";
  }

  return setRow(R, def.id, def.label, control, note, def.itemScope, ctx.scope, def.wide);
}

/** 按定义表渲染一组行；hideWhenRecommend 的行在「只用推荐」下跳过。 */
function renderSettingRows(
  R: any, defs: SettingRowDef[], ctx: Parameters<typeof renderSettingRow>[2] & {
    currentMode: string;
  },
): any[] {
  // 需求 5（2026-11-24）：相邻两个 pair 行合并进一行两列容器。
  // 先过滤可见性再配对，避免「只用推荐」下出现孤儿 pair（两行都 hideWhenRecommend，
  // 要么一起出现要么一起消失，正常不会孤儿；防御式处理：落单按普通行渲染）。
  const visible = defs
    .filter((d) => !d.hideWhenRecommend || ctx.currentMode !== "recommend");
  const out: any[] = [];
  for (let i = 0; i < visible.length; i++) {
    const d = visible[i];
    const nxt = visible[i + 1];
    if (d.pair && nxt && nxt.pair) {
      out.push(R.createElement("div", {
        key: "pair-" + d.id + "+" + nxt.id,
        className: "qm-set-rowpair",
        "data-qm-rowpair": "1",
      }, [
        renderSettingRow(R, d, ctx),
        renderSettingRow(R, nxt, ctx),
      ]));
      i++;
    } else {
      out.push(renderSettingRow(R, d, ctx));
    }
  }
  return out;
}

/** ══════════════════════════════════════════════════════════════════════
 *  时间策略页签（US-024，2026-11-23）
 *  ══════════════════════════════════════════════════════════════════════
 *
 *  对齐 boss 定稿设计稿 demo/统一配置-时间策略-demo-v3.html。
 *
 *  交互约定（设计稿「待确认」六条 + 本轮补充）：
 *    ① 非编辑态紧凑布局，卡片只读展示，看不到任何输入框
 *    ② 布尔参数用小开关表达开/关（不用删除线）
 *    ③ 编辑态**原位展开**（卡片就地变表单），其余卡片不动
 *    ④ 命中态淡蓝底 + 左侧蓝条 + 「生效中」徽标
 *    ⑤ 编辑按钮常显边框，一眼可辨"可编辑"
 *    ⑥ 运行参数页一行两列压缩高度（见 runTab）
 *
 *  为什么编辑态是"原位展开"而不是弹窗：卡片信息密度低，弹窗会遮住
 *  其它策略，用户比对"这条和那条时段是否重叠"时就看不见了。原位展开
 *  保留了上下文。
 */

/** 把 HH:MM 格式化成展示串；跨零点时补「次日」提示。
 *  跨零点判定与后端一致：start > end（后端 match_schedule 同口径）。 */
function tsTimeLabel(start: string, end: string): any[] {
  const s = String(start || "");
  const e = String(end || "");
  const cross = s && e && s !== e && s > e;
  const kids: any[] = [s + " → " + e];
  if (cross) {
    kids.push({ __nt: true } as any);
  }
  return kids;
}

/** 渲染时间段文本（含跨零点「次日」小字）。
 *  React.createElement 不接受普通对象，所以这里返回元素数组由调用方拼。 */
function tsTimeNode(R: any, start: string, end: string): any {
  const s = String(start || "");
  const e = String(end || "");
  const cross = !!s && !!e && s !== e && s > e;
  const kids: any[] = [R.createElement("span", { key: "t" }, s + " → " + e)];
  if (cross) {
    kids.push(R.createElement("span", { key: "nt", className: "nt" }, "次日"));
  }
  return R.createElement("span", { className: "qm-set-tstime" }, kids);
}

/** 取参数组/通知配置的显示名（找不到时回退 id，再找不到回退「未引用」）。 */
function libNameById(list: any[], id: string, fallback: string): string {
  const key = String(id || "");
  if (!key) return fallback;
  const hit = list.filter((x: any) => String(x && x.id) === key)[0];
  return hit ? String(hit.name || hit.id || key) : (key + "（已删除）");
}

/** 参数组内容 → 展示胶囊（模式 / 模型 / 两个开关）。 */
function paramSetChips(R: any, params: any): any[] {
  const p = params || {};
  const MODE_TXT: Record<string, string> = {
    ai: "自动分析", recommend: "只用推荐", manual: "人工",
  };
  const chips: any[] = [];
  if (p.mode) {
    chips.push(R.createElement("span", {
      key: "m", className: "qm-set-tschip mode",
    }, MODE_TXT[String(p.mode)] || String(p.mode)));
  }
  if (p.model_id) {
    chips.push(R.createElement("span", { key: "md", className: "qm-set-tschip" },
      String(p.model_id)));
  }
  const sw = (key: string, label: string) => R.createElement("span", {
    key, className: "qm-set-tssw" + (p[key] ? " on" : ""),
  }, [
    R.createElement("span", { key: "i", className: "mini" }),
    R.createElement("span", { key: "l", className: "lb" }, label),
  ]);
  // 两个开关恒显示（哪怕 false）：展示态要完整反映这组参数，
  // 只显示 true 的话用户看不出"这组是把并行关掉的"。
  chips.push(sw("with_context", "携带上下文"));
  chips.push(sw("parallel", "并行分析"));
  return chips;
}

// 暂停倒计时显示基准（2026-11-30 修复 off-by-one「05:01」）：
// 后端 `until` = 后端时钟 + N 分钟，`pause.remain` 是后端同一时钟算出的准确剩余秒
// （刚暂停恒为 300）。旧实现用 `until - 前端Date.now()` 再 ceil，前端时钟比后端慢
// 约 1 秒时得 300.5 → ceil=301 → 显示「05:01」。改为：首次看到某 until 时记住后端的
// remain 与当时前端时刻，之后每帧 = remain - 已过前端秒数。until 不变（同一次暂停）
// 就沿用基准连续递减；until 变化（重新暂停）才重置。全程不依赖两端时钟对齐。
const _qmPauseDisplayBase: Record<string, { until: number; remain: number; seenAt: number }> = {};

/** 单条策略卡（展示态 / 编辑态二选一）。 */
function renderScheduleCard(
  R: any, item: any, idx: number,
  ctx: {
    activeId: string | null;
    pauses: Record<string, { until: number; remain: number }>;
    editing: boolean;
    draft: any;
    paramSets: any[];
    notifyProfiles: any[];
    busy: boolean;
    nowSec: number;
  },
): any {
  const id = String(item.id || "");
  const isHit = !!ctx.activeId && ctx.activeId === id;
  // 暂停中：后端 match_schedule 会跳过，所以这条此刻 activeId 不会等于它；
  // 但用户仍需在卡片上看到「暂停中」+倒计时+「恢复」按钮。
  const pause = ctx.pauses[id];
  const isPaused = !!pause && pause.remain > 0;
  // 倒计时：用后端准确 remain 作首帧基准，前端只按本地时钟递减（消除时钟偏差导致的 05:01）
  let remainSec = 0;
  if (isPaused) {
    const b = _qmPauseDisplayBase[id];
    if (!b || b.until !== pause.until) {
      _qmPauseDisplayBase[id] = { until: pause.until, remain: pause.remain, seenAt: ctx.nowSec };
      remainSec = pause.remain;                       // 首帧 = 后端准确值（300 → 05:00）
    } else {
      remainSec = Math.max(0, b.remain - Math.floor((ctx.nowSec - b.seenAt) / 1000));
    }
    if (remainSec <= 0) delete _qmPauseDisplayBase[id];
  } else {
    delete _qmPauseDisplayBase[id];
  }
  const mm = String(Math.floor(remainSec / 60)).padStart(2, "0");
  const ss = String(remainSec % 60).padStart(2, "0");
  const cls = "qm-set-tscard"
    + (isHit ? " qm-set-tshit" : "")
    + (isPaused ? " qm-set-tspaused" : "")
    + (ctx.editing ? " qm-set-tsedit" : "");

  // ── 编辑态 ──────────────────────────────────────────────────────
  if (ctx.editing && ctx.draft) {
    const d = ctx.draft;
    const setD = (field: string, v: string) => {
      d[field] = v;
      settingsRenderPanel();
    };
    // 动态 data 属性必须先算好键名：对象字面量里不能用 "a" + b 当键
    // （esbuild 直接报 Expected ":" but found "+"）。
    const timeInput = (field: "start" | "end") => {
      const props: any = {
        key: field, type: "time",
        // 需求 4（2026-11-24）：显示秒（HH:mm:ss）。开始默认 :00、结束默认 :59，
        // 消除 23:59:01~23:59:59 的空缺；step=1 是原生 time 输入显示秒的开关。
        step: 1, value: String(d[field] || ""),
        onChange: (e: any) => setD(field, e && e.target ? String(e.target.value) : ""),
      };
      props["data-qm-ts-" + field] = id;
      return R.createElement("input", props);
    };
    const refSel = (field: "param_set_id" | "notify_profile_id",
                    list: any[], placeholder: string) => {
      const opts: any[] = [R.createElement("option", { key: "none", value: "" },
        placeholder)];
      list.forEach((x: any, i: number) => {
        opts.push(R.createElement("option", { key: "o" + i, value: String(x.id) },
          String(x.name || x.id)));
      });
      // 已引用但库条目已被删：补一个占位项，否则 select 会静默显示第一项，
      // 用户以为引用还在（实测过的坑：未匹配 value 时浏览器回落到首项）。
      const cur = String(d[field] || "");
      if (cur && !list.some((x: any) => String(x.id) === cur)) {
        opts.push(R.createElement("option", { key: "gone", value: cur },
          cur + "（已删除）"));
      }
      const selProps: any = {
        key: field, className: "qm-set-native", value: cur,
        onChange: (e: any) => setD(field, e && e.target ? String(e.target.value) : ""),
      };
      selProps["data-qm-ts-" + field] = id;
      return R.createElement("select", selProps, opts);
    };

    // 编辑态与展示态必须带同一个定位属性：否则「切到编辑态后还剩几张卡」
    // 这类断言会把正在编辑的那张漏掉（本轮实测：编辑 sc-2 时判据数出 2 张
    // 卡而非 3 张，实际 DOM 是对的，是属性只挂在展示态上）。
    const editProps: any = { className: cls, key: "sc" + id };
    if (id) editProps["data-qm-ts-card"] = id;
    return R.createElement("div", editProps,
      R.createElement("div", { className: "qm-set-tstop" }, [
        R.createElement("span", { className: "qm-set-tsidx" }, String(idx + 1)),
        R.createElement("span", { className: "qm-set-tsname qm-set-namefield" },
          R.createElement("label", { key: "nl" }, "名称"),
          R.createElement("input", {
            type: "text", value: String(d.name || ""),
            placeholder: "策略名称（如：夜间值守）",
            className: "qm-set-input" + (d.nameErr ? " qm-set-input-err" : ""),
            style: { width: "100%" },
            "data-qm-ts-name": id,
            onChange: (e: any) => {
              d.nameErr = "";
              setD("name", e && e.target ? String(e.target.value) : "");
            },
          }),
          d.nameErr ? R.createElement("span", {
            key: "ne", className: "qm-set-nameerr", "data-qm-name-err": id,
          }, d.nameErr) : null),
      ]),
      R.createElement("div", { className: "qm-set-tsform" }, [
        R.createElement("div", { className: "qm-set-tsf full", key: "time" }, [
          R.createElement("label", { key: "l" }, "生效时间段"),
          R.createElement("div", { className: "fc", key: "c" }, [
            timeInput("start"),
            R.createElement("span", { key: "d", className: "qm-set-tsdash" }, "→"),
            timeInput("end"),
          ]),
        ]),
        R.createElement("div", { className: "qm-set-tsf", key: "ps" }, [
          R.createElement("label", { key: "l" }, [
            R.createElement("span", { key: "t" }, "问卷参数组"),
            R.createElement("span", { key: "g", className: "tag" }, "引用"),
          ]),
          R.createElement("div", { className: "fc", key: "c" },
            refSel("param_set_id", ctx.paramSets, "不覆盖参数")),
        ]),
        R.createElement("div", { className: "qm-set-tsf", key: "np" }, [
          R.createElement("label", { key: "l" }, [
            R.createElement("span", { key: "t" }, "通知配置"),
            R.createElement("span", { key: "g", className: "tag" }, "引用"),
          ]),
          R.createElement("div", { className: "fc", key: "c" },
            refSel("notify_profile_id", ctx.notifyProfiles, "不覆盖通知")),
        ]),
      ]),
      R.createElement("div", { className: "qm-set-tsfoot" }, [
        R.createElement("span", { key: "n", className: "note" },
          "参数组内容在「运行参数 › 问卷参数组」里改"),
        R.createElement("button", {
          key: "cancel", type: "button", className: "qm-set-btn",
          "data-qm-ts-cancel": id,
          disabled: !!ctx.busy,
          onClick: () => {
            settingsState.schedEdit = "";
            settingsState.schedDraft = null;
            settingsRenderPanel();
          },
        }, "取消"),
        R.createElement("button", {
          key: "ok", type: "button", className: "qm-set-btn qm-set-btnprimary",
          "data-qm-ts-save": id,
          disabled: !!ctx.busy,
          onClick: () => {
            const name = requireLibName(d, "时间策略");
            if (!name) return;
            const payload = {
              name,
              start: String(d.start || "00:00"),
              end: String(d.end || "23:59"),
              param_set_id: String(d.param_set_id || ""),
              notify_profile_id: String(d.notify_profile_id || ""),
            };
            void (d.id
              ? saveSchedule(Object.assign({ id: String(d.id) }, payload))
              : saveSchedule(payload));
          },
        }, ctx.busy ? "保存中…" : "完成"),
      ]),
    );
  }

  // ── 展示态 ──────────────────────────────────────────────────────
  const psId = String(item.param_set_id || "");
  const npId = String(item.notify_profile_id || "");
  const ps = ctx.paramSets.filter((x: any) => String(x.id) === psId)[0];
  return R.createElement("div", { className: cls, key: "sc" + id,
                                  "data-qm-ts-card": id }, [
    R.createElement("div", { className: "qm-set-tstop", key: "top" }, [
      R.createElement("span", { key: "i", className: "qm-set-tsidx" }, String(idx + 1)),
      R.createElement("span", { key: "n", className: "qm-set-tsname" },
        String(item.name || "未命名策略")),
      isHit ? R.createElement("span", { key: "b", className: "qm-set-tsbadge" }, "生效中") : null,
      isPaused ? R.createElement("span", { key: "bp", className: "qm-set-tsbadge qm-set-tspausedbadge" },
        "暂停中") : null,
      R.createElement("span", { key: "t", style: { display: "contents" } },
        tsTimeNode(R, item.start, item.end)),
      R.createElement("span", { key: "s", className: "qm-set-tssp" }),
      R.createElement("div", { key: "a", className: "qm-set-tsacts" }, [
        // 暂停倒计时（暂停中显示，如「暂停 04:37」）
        isPaused ? R.createElement("span", {
          key: "cd", className: "qm-set-tscountdown", "data-qm-ts-countdown": id,
        }, "暂停 " + mm + ":" + ss) : null,
        // 暂停/恢复按钮：仅命中或暂停中的卡显示（Q3 裁定）
        (isHit || isPaused) ? R.createElement("button", {
          key: "p", type: "button",
          className: "qm-set-tsbtn qm-set-tspause" + (isPaused ? " qm-set-tsresume" : ""),
          "data-qm-ts-pause": id,
          title: isPaused ? "立即恢复这条策略" : "暂停当前生效策略（可在行为参数设置时长）",
          disabled: !!ctx.busy,
          onClick: () => { void toggleSchedulePause(id, isPaused); },
        }, isPaused
          ? ["恢复 ", svgIcon(R, "play", "currentColor", 12)]
          : ["暂停 ", svgIcon(R, "pause", "currentColor", 12)]) : null,
        R.createElement("button", {
          key: "e", type: "button", className: "qm-set-tsbtn",
          "data-qm-ts-edit": id,
          onClick: () => {
            settingsState.schedEdit = id;
            settingsState.schedDraft = {
              id,
              name: String(item.name || ""),
              start: String(item.start || ""),
              end: String(item.end || ""),
              param_set_id: psId,
              notify_profile_id: npId,
            };
            settingsRenderPanel();
          },
        }, ["编辑 ", svgIcon(R, "edit", "currentColor", 12)]),
        R.createElement("button", {
          key: "d", type: "button", className: "qm-set-tsbtn qm-set-tsdel",
          "data-qm-ts-del": id, title: "删除这条策略",
          disabled: !!ctx.busy,
          onClick: () => {
            // 需求 1（2026-11-24）：二次确认气泡，避免误删。
            requestDeleteConfirm("ts", id, String(item.name || "未命名策略"));
          },
        }, "✕"),
      ]),
    ]),
    R.createElement("div", { className: "qm-set-tsrefs", key: "refs" }, [
      R.createElement("span", { key: "l1", className: "v" }, "参数组"),
      R.createElement("span", { key: "s1", className: "sep" }, "·"),
      R.createElement("span", { key: "v1" },
        libNameById(ctx.paramSets, psId, "未引用（不覆盖参数）")),
      R.createElement("span", { key: "s2", className: "sep" }, "|"),
      R.createElement("span", { key: "l2", className: "v" }, "通知"),
      R.createElement("span", { key: "s3", className: "sep" }, "·"),
      R.createElement("span", { key: "v2" },
        libNameById(ctx.notifyProfiles, npId, "未引用（不覆盖通知）")),
    ]),
    ps ? R.createElement("div", { className: "qm-set-tschips", key: "chips" },
      paramSetChips(R, ps.params)) : null,
  ]);
}

/** 时间策略页签主体。 */
function tsTabBody(R: any): any[] {
  const lib = settingsState.libs;
  const kids: any[] = [];

  // ── 此刻生效横条 ──────────────────────────────────────────────
  const active = lib.schedules.filter(
    (s: any) => lib.activeId && String(s.id) === String(lib.activeId))[0];
  if (active) {
    const ps = lib.paramSets.filter(
      (x: any) => String(x.id) === String(active.param_set_id || ""))[0];
    const np = lib.notifyProfiles.filter(
      (x: any) => String(x.id) === String(active.notify_profile_id || ""))[0];
    const now = new Date();
    const hhmm = ("0" + now.getHours()).slice(-2) + ":"
      + ("0" + now.getMinutes()).slice(-2);
    kids.push(R.createElement("div", {
      className: "qm-set-nowbar", key: "nowbar", "data-qm-nowbar": "hit",
    }, [
      R.createElement("span", { key: "i" }, svgIcon(R, "clock", "currentColor", 13)),
      R.createElement("span", { key: "t" }, [
        "当前时间 ", R.createElement("b", { key: "b1" }, hhmm),
        " 命中「", R.createElement("b", { key: "b2" }, String(active.name || "")),
        "」",
        ps ? [" → 参数组 ", R.createElement("b", { key: "b3" }, String(ps.name || ""))] : " → 不覆盖参数",
        np ? [" · 通知 ", R.createElement("b", { key: "b4" }, String(np.name || ""))] : " · 不覆盖通知",
      ]),
    ]));
  } else {
    kids.push(R.createElement("div", {
      className: "qm-set-nowbar fallback", key: "nowbar", "data-qm-nowbar": "none",
    }, [
      R.createElement("span", { key: "i" }, svgIcon(R, "clock", "currentColor", 13)),
      R.createElement("span", { key: "t" }, [
        lib.schedules.length
          ? "当前时刻没有命中任何时间策略 → 使用「运行参数 › "
          : "尚未配置时间策略 → 所有会话都使用「运行参数 › ",
        R.createElement("b", { key: "b1" }, "默认参数"),
        "」",
      ]),
    ]));
  }

  // ── 操作结果提示（引用冲突的原因必须可见）───────────────────────
  if (lib.msg) {
    kids.push(R.createElement("div", {
      key: "msg",
      className: "qm-set-schednote",
      style: lib.msgKind === "error"
        ? { borderColor: "#f3c2bd", background: "rgba(217,48,37,.05)",
            color: "#b3261e" }
        : undefined,
      "data-qm-libs-msg": lib.msgKind,
    }, lib.msg));
  }

  // ── 策略列表 / 空态 ──────────────────────────────────────────
  if (!lib.schedules.length && settingsState.schedEdit !== "__new__") {
    kids.push(R.createElement("div", { className: "qm-set-tsempty", key: "empty" }, [
      R.createElement("b", { key: "t" }, "还没有时间策略"),
      "当前使用默认参数运行。",
      R.createElement("br", { key: "br" }),
      "如需按时间段自动切换（如夜间全自动、白天人工），添加一条即可。",
    ]));
  } else {
    const cards = lib.schedules.map((it: any, i: number) =>
      renderScheduleCard(R, it, i, {
        activeId: lib.activeId,
        pauses: lib.pauses || {},
        nowSec: Date.now(),
        editing: settingsState.schedEdit === String(it.id),
        draft: settingsState.schedDraft,
        paramSets: lib.paramSets,
        notifyProfiles: lib.notifyProfiles,
        busy: lib.busy,
      }));
    // 新建中的空卡：走同一条渲染路径，只是 item 是个空白对象
    if (settingsState.schedEdit === "__new__" && settingsState.schedDraft) {
      cards.push(renderScheduleCard(R, {}, lib.schedules.length, {
        activeId: lib.activeId,
        pauses: {},
        nowSec: Date.now(),
        editing: true,
        draft: settingsState.schedDraft,
        paramSets: lib.paramSets,
        notifyProfiles: lib.notifyProfiles,
        busy: lib.busy,
      }));
    }
    kids.push(R.createElement("div", { className: "qm-set-tslist", key: "list" }, cards));
  }

  // ── 添加按钮 ──────────────────────────────────────────────────
  if (settingsState.schedEdit !== "__new__") {
    kids.push(R.createElement("button", {
      type: "button", key: "add",
      className: "qm-set-btn qm-set-btnnew",
      "data-qm-ts-add": "1",
      disabled: !!lib.busy,
      onClick: () => {
        settingsState.schedEdit = "__new__";
        settingsState.schedDraft = {
          // 需求 4（2026-11-24）：开始秒默认 :00、结束秒默认 :59，
          // 消除「结束分钟最后一秒」的空缺（如 23:59:59）。
          id: "", name: "", start: "08:00:00", end: "18:00:59",
          param_set_id: "", notify_profile_id: "",
        };
        settingsRenderPanel();
      },
    }, lib.schedules.length ? "＋ 添加时间策略" : "＋ 添加时间策略"));
  }

  return kids;
}

/** ══════════════════════════════════════════════════════════════════════
 *  运行参数 › 问卷参数组 / 通知配置（US-024，2026-11-23）
 *  ══════════════════════════════════════════════════════════════════════
 *
 *  两个库的编辑态都用「模块级草稿 + 整树重绘」的既有写法（settingsState
 *  是普通对象、settingsRenderPanel 整树重渲染），与 stale 页签同款。
 *  不用 React hooks 的原因：这个面板本身就是无 hooks 架构，混用会让
 *  重绘时 hooks 顺序错乱。
 */

/** 参数组编辑草稿（模块级，与 schedDraft 同族）。 */
let paramSetDraft: {
  id: string; name: string; mode: string; model_id: string;
  template_id: string; with_context: boolean; parallel: boolean;
} | null = null;

/** 通知配置编辑草稿。 */
let notifyProfileDraft: {
  id: string; name: string; pc: string; bg: string;
} | null = null;

/** 渲染单个参数组的编辑态表单。 */
function renderParamSetEditor(
  R: any, d: NonNullable<typeof paramSetDraft>,
  ctx: {
    groups: ProviderGroup[]; tplChoices: any[]; tplOpts: string[];
    usedBy: string[];
  },
): any {
  const MODE_OPTS: Array<{ v: string; l: string }> = [
    { v: "ai", l: "自动分析" }, { v: "recommend", l: "只用推荐" }, { v: "manual", l: "人工" },
  ];
  const set = (k: string, v: any) => { (d as any)[k] = v; settingsRenderPanel(); };
  const modeSel = () => R.createElement("select", {
    key: "mode", value: d.mode, "data-qm-ps-mode": d.id || "new",
    onChange: (e: any) => set("mode", e && e.target ? String(e.target.value) : "manual"),
  }, MODE_OPTS.map((o) => R.createElement("option", { key: o.v, value: o.v }, o.l)));

  const tplSel = () => {
    const opts: any[] = [R.createElement("option", { key: "none", value: "" }, "（不指定）")];
    ctx.tplChoices.forEach((c: any, i: number) => {
      opts.push(R.createElement("option", { key: "t" + i, value: String(c.value) },
        String(c.label)));
    });
    const cur = String(d.template_id || "");
    if (cur && !ctx.tplChoices.some((c: any) => String(c.value) === cur)) {
      opts.push(R.createElement("option", { key: "gone", value: cur }, cur + "（已删除）"));
    }
    return R.createElement("select", {
      key: "tpl", value: cur, "data-qm-ps-tpl": d.id || "new",
      onChange: (e: any) => set("template_id", e && e.target ? String(e.target.value) : ""),
    }, opts);
  };

  const sw = (k: "with_context" | "parallel", label: string) => {
    // 动态 data 键必须先算好（对象字面量里不能用 "a" + b 作键）
    const swProps: any = {
      key: "s", className: "qm-set-switch" + (d[k] ? " qm-set-switch-on" : ""),
      role: "switch", "aria-checked": d[k] ? "true" : "false",
      tabIndex: 0,
      onClick: () => set(k, !d[k]),
    };
    swProps["data-qm-ps-" + k] = d.id || "new";
    return R.createElement("div", { key: k, className: "qm-set-pitem inline" }, [
      R.createElement("label", { key: "l" }, label),
      R.createElement("div", swProps,
        R.createElement("span", { key: "k", className: "qm-set-knob" })),
    ]);
  };

  return R.createElement("div", { className: "qm-set-pmcard", key: "editor" }, [
    R.createElement("div", { className: "qm-set-pmhead", key: "h" }, [
      R.createElement("div", { key: "nf", className: "qm-set-namefield" }, [
        R.createElement("label", { key: "nl" }, "名称"),
        R.createElement("input", {
          key: "n", type: "text",
          className: "qm-set-input" + (d.nameErr ? " qm-set-input-err" : ""),
          style: { flex: "1 1 auto" },
          value: d.name, placeholder: "参数组名称（如：夜间全自动）",
          "data-qm-ps-name": d.id || "new",
          onChange: (e: any) => {
            d.nameErr = "";
            set("name", e && e.target ? String(e.target.value) : "");
          },
        }),
        d.nameErr ? R.createElement("span", {
          key: "ne", className: "qm-set-nameerr",
          "data-qm-name-err": d.id || "new",
        }, d.nameErr) : null,
      ]),
    ]),
    R.createElement("div", { className: "qm-set-pgrid", key: "g" }, [
      R.createElement("div", { className: "qm-set-pitem", key: "mode" }, [
        R.createElement("label", { key: "l" }, "答题模式"), modeSel()]),
      R.createElement("div", { className: "qm-set-pitem", key: "tpl" }, [
        R.createElement("label", { key: "l" }, "提示词模板"), tplSel()]),
      R.createElement("div", { className: "qm-set-pitem full", key: "model" }, [
        R.createElement("label", { key: "l" }, "默认模型"),
        R.createElement("div", { key: "c" }, setModelPicker(
          R, "psmodel", String(d.model_id || ""), ctx.groups,
          (v: string) => set("model_id", v))),
      ]),
      R.createElement("div", { className: "qm-set-pitem full", key: "sws" }, [
        R.createElement("div", { key: "inner", style: { display: "flex", gap: "18px" } },
          [sw("with_context", "携带上下文"), sw("parallel", "并行分析")]),
      ]),
    ]),
    R.createElement("div", { className: "qm-set-tsfoot", key: "f" }, [
      R.createElement("span", { key: "n", className: "note" },
        ctx.usedBy.length
          ? ("当前被 " + ctx.usedBy.length + " 条策略引用：" + ctx.usedBy.join("、"))
          : "尚未被任何策略引用"),
      R.createElement("button", {
        key: "c", type: "button", className: "qm-set-btn",
        "data-qm-ps-cancel": d.id || "new",
        onClick: () => { paramSetDraft = null; settingsRenderPanel(); },
      }, "取消"),
      R.createElement("button", {
        key: "s", type: "button", className: "qm-set-btn qm-set-btnprimary",
        "data-qm-ps-save": d.id || "new",
        disabled: !!settingsState.libs.busy,
        onClick: () => {
          const name = requireLibName(paramSetDraft, "参数组");
          if (!name) return;
          const payload: any = {
            name,
            params: {
              mode: d.mode, model_id: d.model_id,
              template_id: d.template_id,
              with_context: d.with_context, parallel: d.parallel,
            },
          };
          if (d.id) payload.id = d.id;
          void (async () => {
            const ok = await saveParamSet(payload);
            if (ok) { paramSetDraft = null; settingsRenderPanel(); }
          })();
        },
      }, settingsState.libs.busy ? "保存中…" : "保存"),
    ]),
  ]);
}

/** 问卷参数组分类主体。 */
function paramSetsBody(
  R: any,
  ctx: { groups: ProviderGroup[]; tplChoices: any[]; tplOpts: string[] },
): any[] {
  const lib = settingsState.libs;
  const kids: any[] = [];

  kids.push(R.createElement("div", {
    className: "qm-set-schednote", key: "note", "data-qm-runs-note": "param-sets",
  }, [
    R.createElement("div", { key: "t", className: "qm-set-schednotetitle" },
      "问卷参数组是时间策略的引用对象"),
    R.createElement("div", { key: "d", className: "qm-set-schednotedesc" },
      "一条时间策略命中后，会用这里选中的参数组覆盖「默认参数」。"
      + "被策略引用的参数组不能直接删除（需先解除引用）。"),
  ]));

  if (lib.msg) {
    kids.push(R.createElement("div", {
      key: "msg", className: "qm-set-schednote",
      style: lib.msgKind === "error"
        ? { borderColor: "#f3c2bd", background: "rgba(217,48,37,.05)", color: "#b3261e" }
        : undefined,
      "data-qm-libs-msg": lib.msgKind,
    }, lib.msg));
  }

  // 编辑态优先渲染（原位展开：在它自己那张卡的位置）
  const editingId = paramSetDraft ? (paramSetDraft.id || "__new__") : "";
  const cards: any[] = [];
  if (lib.paramSets.length === 0 && !paramSetDraft) {
    cards.push(R.createElement("div", { className: "qm-set-tsempty", key: "empty" }, [
      R.createElement("b", { key: "t" }, "还没有问卷参数组"),
      "可以创建多套参数（如「白天人工」「夜间全自动」），再在时间策略里按时间段引用。",
    ]));
  }
  lib.paramSets.forEach((ps: any, i: number) => {
    const id = String(ps.id || "");
    const usedBy = (ps.used_by || []).map((x: any) => String(x.name || x.id));
    // 编辑态：用编辑器替换这张卡
    if (paramSetDraft && editingId === id) {
      cards.push(renderParamSetEditor(R, paramSetDraft, {
        groups: ctx.groups, tplChoices: ctx.tplChoices, tplOpts: ctx.tplOpts, usedBy,
      }));
      return;
    }
    const p = ps.params || {};
    const MODE_TXT: Record<string, string> = {
      ai: "自动分析", recommend: "只用推荐", manual: "人工",
    };
    const usedCls = "qm-set-pmused" + (usedBy.length ? "" : "");
    cards.push(R.createElement("div", { className: "qm-set-pmcard", key: "ps" + i,
                                       "data-qm-ps-card": id }, [
      R.createElement("div", { className: "qm-set-pmhead", key: "h" }, [
        R.createElement("span", { key: "n", className: "qm-set-pmname" },
          String(ps.name || "未命名")),
        R.createElement("span", { key: "u", className: usedCls },
          usedBy.length ? ("被 " + usedBy.length + " 条策略引用") : "未被引用"),
        R.createElement("span", { key: "sp", style: { flex: "1" } }),
        R.createElement("button", {
          key: "e", type: "button", className: "qm-set-tsbtn",
          "data-qm-ps-edit": id,
          onClick: () => {
            paramSetDraft = {
              id, name: String(ps.name || ""),
              mode: String(p.mode || "manual"),
              model_id: String(p.model_id || ""),
              template_id: String(p.template_id || ""),
              with_context: !!p.with_context,
              parallel: !!p.parallel,
            };
            settingsRenderPanel();
          },
        }, ["编辑 ", svgIcon(R, "edit", "currentColor", 12)]),
        R.createElement("button", {
          key: "d", type: "button", className: "qm-set-tsbtn qm-set-tsdel",
          "data-qm-ps-del": id,
          disabled: !!lib.busy,
          title: usedBy.length
            ? "被策略引用，需先解除引用（或确认后强制删除）"
            : "删除该参数组",
          onClick: () => {
            // 需求 1（2026-11-24）：二次确认气泡；409 引用冲突提示移到
            // executeConfirmedDelete 的 ps 分支统一处理。
            requestDeleteConfirm("ps", id, String(ps.name || "未命名参数组"));
          },
        }, "✕"),
      ]),
      R.createElement("div", { className: "qm-set-pgrid", key: "g" }, [
        R.createElement("div", { className: "qm-set-pitem", key: "m" }, [
          R.createElement("label", { key: "l" }, "答题模式"),
          R.createElement("span", { key: "v", style: { fontSize: "12px" } },
            MODE_TXT[String(p.mode || "")] || "未设置"),
        ]),
        R.createElement("div", { className: "qm-set-pitem", key: "md" }, [
          R.createElement("label", { key: "l" }, "默认模型"),
          R.createElement("span", { key: "v", style: { fontSize: "12px" } },
            String(p.model_id || "跟随当前对话模型")),
        ]),
        R.createElement("div", { className: "qm-set-pitem full", key: "sw" }, [
          R.createElement("div", { key: "i", style: { display: "flex", gap: "18px" } }, [
            R.createElement("span", { key: "c", className: "qm-set-tssw" + (p.with_context ? " on" : "") }, [
              R.createElement("span", { key: "k", className: "mini" }),
              R.createElement("span", { key: "l" }, "携带上下文"),
            ]),
            R.createElement("span", { key: "p2", className: "qm-set-tssw" + (p.parallel ? " on" : "") }, [
              R.createElement("span", { key: "k", className: "mini" }),
              R.createElement("span", { key: "l" }, "并行分析"),
            ]),
          ]),
        ]),
      ]),
    ]));
  });

  // 新建态（放在列表末尾，符合"添加"的直觉位置）
  if (paramSetDraft && editingId === "__new__") {
    cards.push(renderParamSetEditor(R, paramSetDraft, {
      groups: ctx.groups, tplChoices: ctx.tplChoices, tplOpts: ctx.tplOpts, usedBy: [],
    }));
  }

  kids.push(R.createElement("div", { className: "qm-set-pmlist", key: "list" }, cards));

  if (!(paramSetDraft && editingId === "__new__")) {
    kids.push(R.createElement("button", {
      type: "button", key: "add", className: "qm-set-btn qm-set-btnnew qm-set-pmadd",
      "data-qm-ps-add": "1",
      disabled: !!lib.busy,
      onClick: () => {
        paramSetDraft = {
          id: "", name: "", mode: "manual", model_id: "",
          template_id: "", with_context: false, parallel: false,
        };
        settingsRenderPanel();
      },
    }, "＋ 新建问卷参数组"));
  }
  return kids;
}

/** 通知配置分类主体。 */
function notifyProfilesBody(R: any): any[] {
  const lib = settingsState.libs;
  const kids: any[] = [];

  kids.push(R.createElement("div", {
    className: "qm-set-schednote", key: "note", "data-qm-runs-note": "notify-profiles",
  }, [
    R.createElement("div", { key: "t", className: "qm-set-schednotetitle" },
      "命名通知配置，供时间策略按时间段引用"),
    R.createElement("div", { key: "d", className: "qm-set-schednotedesc" },
      "一条配置只描述「用哪个渠道」，渠道凭据（Token / Webhook）仍由各渠道自身维护。"
      + "因此同一份配置可以被多条策略安全引用。"),
  ]));

  // 渠道选项来自后端探测结果（可用性判定在 /notify/channels，前端不重算）
  const chanOpts = (scene: "pc" | "bg"): Array<{ v: string; l: string }> => {
    const list = (settingsState.notifyChannels || [])
      .filter((c: any) => scene !== "bg" || String(c.channel) !== "browser")
      .map((c: any) => ({ v: String(c.channel || "off"), l: String(c.label || c.channel) }));
    // 保证 off 一定在首位（「关闭」是合法且默认的选择）
    const hasOff = list.some((o: any) => o.v === "off");
    return hasOff ? list : [{ v: "off", l: "关闭" }].concat(list);
  };

  if (lib.msg) {
    kids.push(R.createElement("div", {
      key: "msg", className: "qm-set-schednote",
      style: lib.msgKind === "error"
        ? { borderColor: "#f3c2bd", background: "rgba(217,48,37,.05)", color: "#b3261e" }
        : undefined,
      "data-qm-libs-msg": lib.msgKind,
    }, lib.msg));
  }

  const cards: any[] = [];
  const editingId = notifyProfileDraft ? (notifyProfileDraft.id || "__new__") : "";
  if (lib.notifyProfiles.length === 0 && !notifyProfileDraft) {
    cards.push(R.createElement("div", { className: "qm-set-tsempty", key: "empty" }, [
      R.createElement("b", { key: "t" }, "还没有通知配置"),
      "创建后可在时间策略里按时间段引用（如夜间用值班号，白天用工作群）。",
    ]));
  }

  lib.notifyProfiles.forEach((np: any, i: number) => {
    const id = String(np.id || "");
    const usedBy = (np.used_by || []).map((x: any) => String(x.name || x.id));
    const ch = np.channels || {};

    if (notifyProfileDraft && editingId === id) {
      const d = notifyProfileDraft;
      const set = (k: "name" | "pc" | "bg", v: string) => { d[k] = v; settingsRenderPanel(); };
      const sel = (scene: "pc" | "bg") => {
        const p: any = {
          key: scene, value: String(d[scene] || "off"),
          onChange: (e: any) => set(scene, e && e.target ? String(e.target.value) : "off"),
        };
        p["data-qm-np-" + scene] = id;
        return R.createElement("select", p, chanOpts(scene).map(
          (o) => R.createElement("option", { key: o.v, value: o.v }, o.l)));
      };
      cards.push(R.createElement("div", { className: "qm-set-pmcard", key: "ed" + i }, [
        R.createElement("div", { className: "qm-set-pmhead", key: "h" }, [
          R.createElement("div", { key: "nf", className: "qm-set-namefield" }, [
            R.createElement("label", { key: "nl" }, "名称"),
            R.createElement("input", {
              key: "n", type: "text",
              className: "qm-set-input" + (d.nameErr ? " qm-set-input-err" : ""),
              style: { flex: "1 1 auto" },
              value: d.name, placeholder: "配置名称（如：值班号通知）",
              "data-qm-np-name": id,
              onChange: (e: any) => {
                d.nameErr = "";
                set("name", e && e.target ? String(e.target.value) : "");
              },
            }),
            d.nameErr ? R.createElement("span", {
              key: "ne", className: "qm-set-nameerr", "data-qm-name-err": id,
            }, d.nameErr) : null,
          ]),
        ]),
        R.createElement("div", { className: "qm-set-pgrid", key: "g" }, [
          R.createElement("div", { className: "qm-set-pitem", key: "pc" }, [
            R.createElement("label", { key: "l" }, "PC 端打开时"), sel("pc")]),
          R.createElement("div", { className: "qm-set-pitem", key: "bg" }, [
            R.createElement("label", { key: "l" }, "后台运行时"), sel("bg")]),
        ]),
        R.createElement("div", { className: "qm-set-tsfoot", key: "f" }, [
          R.createElement("span", { key: "n", className: "note" },
            usedBy.length ? ("被 " + usedBy.length + " 处引用") : "尚未被引用"),
          R.createElement("button", {
            key: "c", type: "button", className: "qm-set-btn",
            "data-qm-np-cancel": id,
            onClick: () => { notifyProfileDraft = null; settingsRenderPanel(); },
          }, "取消"),
          R.createElement("button", {
            key: "s", type: "button", className: "qm-set-btn qm-set-btnprimary",
            "data-qm-np-save": id,
            disabled: !!lib.busy,
            onClick: () => {
              const name = requireLibName(d, "通知配置");
              if (!name) return;
              const payload: any = {
                name,
                channels: { pc: d.pc || "off", bg: d.bg || "off" },
              };
              if (d.id) payload.id = d.id;
              void (async () => {
                const ok = await saveNotifyProfile(payload);
                if (ok) { notifyProfileDraft = null; settingsRenderPanel(); }
              })();
            },
          }, lib.busy ? "保存中…" : "保存"),
        ]),
      ]));
      return;
    }

    const chanLabel = (v: string) => {
      const hit = (settingsState.notifyChannels || [])
        .filter((c: any) => String(c.channel) === String(v))[0];
      return hit ? String(hit.label || v) : (v === "off" ? "关闭" : v);
    };
    cards.push(R.createElement("div", { className: "qm-set-pmcard", key: "np" + i,
                                       "data-qm-np-card": id }, [
      R.createElement("div", { className: "qm-set-pmhead", key: "h" }, [
        R.createElement("span", { key: "n", className: "qm-set-pmname" },
          String(np.name || "未命名")),
        R.createElement("span", { key: "u", className: "qm-set-pmused" },
          usedBy.length ? ("被 " + usedBy.length + " 处引用") : "未被引用"),
        R.createElement("span", { key: "sp", style: { flex: "1" } }),
        R.createElement("button", {
          key: "e", type: "button", className: "qm-set-tsbtn",
          "data-qm-np-edit": id,
          onClick: () => {
            notifyProfileDraft = {
              id, name: String(np.name || ""),
              pc: String(ch.pc || "off"), bg: String(ch.bg || "off"),
            };
            settingsRenderPanel();
          },
        }, ["编辑 ", svgIcon(R, "edit", "currentColor", 12)]),
        R.createElement("button", {
          key: "d", type: "button", className: "qm-set-tsbtn qm-set-tsdel",
          "data-qm-np-del": id, disabled: !!lib.busy,
          onClick: () => {
            // 需求 1（2026-11-24）：二次确认气泡；409 提示移到确认执行器。
            requestDeleteConfirm("np", id, String(np.name || "未命名通知配置"));
          },
        }, "✕"),
      ]),
      R.createElement("div", { className: "qm-set-pgrid", key: "g" }, [
        R.createElement("div", { className: "qm-set-pitem", key: "pc" }, [
          R.createElement("label", { key: "l" }, "PC 端打开时"),
          R.createElement("span", { key: "v", style: { fontSize: "12px" } },
            chanLabel(String(ch.pc || "off"))),
        ]),
        R.createElement("div", { className: "qm-set-pitem", key: "bg" }, [
          R.createElement("label", { key: "l" }, "后台运行时"),
          R.createElement("span", { key: "v", style: { fontSize: "12px" } },
            chanLabel(String(ch.bg || "off"))),
        ]),
      ]),
    ]));
  });

  if (notifyProfileDraft && editingId === "__new__") {
    const d = notifyProfileDraft;
    const set = (k: "name" | "pc" | "bg", v: string) => { d[k] = v; settingsRenderPanel(); };
    const sel = (scene: "pc" | "bg") => {
      const p: any = {
        key: scene, value: String(d[scene] || "off"),
        onChange: (e: any) => set(scene, e && e.target ? String(e.target.value) : "off"),
      };
      p["data-qm-np-" + scene] = "new";
      return R.createElement("select", p, chanOpts(scene).map(
        (o) => R.createElement("option", { key: o.v, value: o.v }, o.l)));
    };
    cards.push(R.createElement("div", { className: "qm-set-pmcard", key: "new" }, [
      R.createElement("div", { className: "qm-set-pmhead", key: "h" }, [
        R.createElement("div", { key: "nf", className: "qm-set-namefield" }, [
          R.createElement("label", { key: "nl" }, "名称"),
          R.createElement("input", {
            key: "n", type: "text",
            className: "qm-set-input" + (d.nameErr ? " qm-set-input-err" : ""),
            style: { flex: "1 1 auto" },
            value: d.name, placeholder: "配置名称（如：值班号通知）",
            "data-qm-np-name": "new",
            onChange: (e: any) => {
              d.nameErr = "";
              set("name", e && e.target ? String(e.target.value) : "");
            },
          }),
          d.nameErr ? R.createElement("span", {
            key: "ne", className: "qm-set-nameerr", "data-qm-name-err": "new",
          }, d.nameErr) : null,
        ]),
      ]),
      R.createElement("div", { className: "qm-set-pgrid", key: "g" }, [
        R.createElement("div", { className: "qm-set-pitem", key: "pc" }, [
          R.createElement("label", { key: "l" }, "PC 端打开时"), sel("pc")]),
        R.createElement("div", { className: "qm-set-pitem", key: "bg" }, [
          R.createElement("label", { key: "l" }, "后台运行时"), sel("bg")]),
      ]),
      R.createElement("div", { className: "qm-set-tsfoot", key: "f" }, [
        R.createElement("span", { key: "n", className: "note" }, "保存后可被时间策略引用"),
        R.createElement("button", {
          key: "c", type: "button", className: "qm-set-btn", "data-qm-np-cancel": "new",
          onClick: () => { notifyProfileDraft = null; settingsRenderPanel(); },
        }, "取消"),
        R.createElement("button", {
          key: "s", type: "button", className: "qm-set-btn qm-set-btnprimary",
          "data-qm-np-save": "new", disabled: !!lib.busy,
          onClick: () => {
            const name = requireLibName(d, "通知配置");
            if (!name) return;
            const payload = {
              name,
              channels: { pc: d.pc || "off", bg: d.bg || "off" },
            };
            void (async () => {
              const ok = await saveNotifyProfile(payload);
              if (ok) { notifyProfileDraft = null; settingsRenderPanel(); }
            })();
          },
        }, lib.busy ? "保存中…" : "保存"),
      ]),
    ]));
  }

  kids.push(R.createElement("div", { className: "qm-set-pmlist", key: "list" }, cards));

  if (!(notifyProfileDraft && editingId === "__new__")) {
    kids.push(R.createElement("button", {
      type: "button", key: "add", className: "qm-set-btn qm-set-btnnew qm-set-pmadd",
      "data-qm-np-add": "1", disabled: !!lib.busy,
      onClick: () => {
        notifyProfileDraft = { id: "", name: "", pc: "off", bg: "off" };
        settingsRenderPanel();
      },
    }, "＋ 新建通知配置"));
  }
  return kids;
}

/** ══════════════════════════════════════════════════════════════════════
 *  运行参数的三个独立分类（2026-11-23 二次拆分）
 *  ══════════════════════════════════════════════════════════════════════
 *
 *  boss 反馈「模型页签里既含通知、又含自定义 API、还含一些基本配置」。
 *  拆分原则：**一个分类只装同一性质的东西**。
 *
 *  这里放的是从原「全局配置」页搬出来的三段：
 *    notifyProfilesCategory —— 通知渠道两行（PC / 后台）
 *    customApiCategory      —— 自定义 API 整卡
 *    behaviorCategory       —— 超时 / 等待阈值 / 拦截记录
 *
 *  搬出来而不是复制：原处已删（否则同一项会出现在两个分类里，
 *  用户改一处看不到另一处变，属最典型的双源漂移）。
 *
 *   这三段内部逻辑**一行未改**（通知测试闸门、API 参数行、阈值钳制），
 *  只换了容器和入口。它们刚在上一轮验证过，重写风险大于收益。
 */

/** 分类说明头（统一版式，四个分类共用，避免各写一套措辞与间距）。 */
function categoryNote(
  R: any, key: string, title: string, desc: string,
): any {
  return R.createElement("div", {
    className: "qm-set-schednote", key: "note-" + key, "data-qm-runs-note": key,
  }, [
    R.createElement("div", { key: "t", className: "qm-set-schednotetitle" }, title),
    R.createElement("div", { key: "d", className: "qm-set-schednotedesc" }, desc),
  ]);
}

/** 分类「通知配置」：双场景渠道选择 + 测试闸门。 */
function notifyProfilesCategory(R: any, scope: string): any[] {
  const kids: any[] = [];
  kids.push(categoryNote(
    R, "notify",
    "通知渠道的可用性由后端判定",
    "频道必须同时满足「已启用 + 凭据完整 + 有真实会话」才可投递；"
    + "不可用的频道会置灰并说明原因。所有频道需先测试通过才允许真正发送。",
  ));
  // 双场景两行（2026-11-19 boss 需求：通知不再固定单选）：
  //   PC 端打开时（可选浏览器/IM）+ 后台运行时（仅 IM）。
  // 后端按页面心跳自动选场景；测试闸门与结果展示两行各自独立。
  kids.push(notifyChannelRow(R, scope, "pc", "PC 端打开时提醒频道"));
  kids.push(notifyChannelRow(R, scope, "bg", "后台运行时提醒频道"));
  return kids;
}

/** 分类「行为参数」：单题超时 / 等待阈值 / 拦截记录。 */
function behaviorCategory(R: any, scope: string): any[] {
  const kids: any[] = [];
  kids.push(categoryNote(
    R, "behavior",
    "这些是全局行为参数，不随时段变化",
    "控制分析超时、等待提示阈值与拦截日志保留量；对全部会话统一生效。",
  ));

  const TO_BY_LABEL: Record<string, number> = {
    "30 秒": 30, "60 秒": 60, "120 秒（默认）": 120, "300 秒": 300, "600 秒": 600,
  };
  const TO_LABEL: Record<number, string> = {
    30: "30 秒", 60: "60 秒", 120: "120 秒（默认）", 300: "300 秒", 600: "600 秒",
  };
  const WAIT_BY_LABEL: Record<string, number> = {
    "30 秒": 30, "60 秒": 60, "120 秒": 120, "180 秒（默认）": 180,
    "300 秒": 300, "600 秒": 600,
  };
  const WAIT_LABEL: Record<number, string> = {
    30: "30 秒", 60: "60 秒", 120: "120 秒", 180: "180 秒（默认）",
    300: "300 秒", 600: "600 秒",
  };

  kids.push(setRow(R, "e6", "单题分析超时",
    setSelect(R, "sel4", TO_LABEL[Number(cfgValue("model_timeout_sec", 120, "global"))] || "120 秒（默认）",
      ["30 秒", "60 秒", "120 秒（默认）", "300 秒", "600 秒"],
      (lb: string) => cfgEdit("model_timeout_sec", TO_BY_LABEL[lb] ?? 120), false),
    "超时后该题按未给出推荐处理（后端保护下限 30 秒）", "global", scope));

  kids.push(setRow(R, "d4", "等待提示阈值",
    setSelect(R, "sel5", WAIT_LABEL[Number(cfgValue("wait_hint_sec", 180, "global"))] || "180 秒（默认）",
      ["30 秒", "60 秒", "120 秒", "180 秒（默认）", "300 秒", "600 秒"],
      (lb: string) => cfgEdit("wait_hint_sec", WAIT_BY_LABEL[lb] ?? 180), false),
    "超过后提示可释放（保护下限 30 秒）", "global", scope));

  // d5 是可配置项（后端 gate_log_limit，0 = 不保留记录），此前误标成只读。
  const LOG_OPTS = ["不保留", "最近 50 条", "最近 200 条（默认）", "最近 500 条", "最近 1000 条"];
  const LOG_MAP: Record<string, number> = {
    "不保留": 0, "最近 50 条": 50, "最近 200 条（默认）": 200,
    "最近 500 条": 500, "最近 1000 条": 1000,
  };
  const LOG_LABEL: Record<number, string> = {
    0: "不保留", 50: "最近 50 条", 200: "最近 200 条（默认）",
    500: "最近 500 条", 1000: "最近 1000 条",
  };
  const lgv = Number(cfgValue("gate_log_limit", 200, "global"));
  kids.push(setRow(R, "d5", "拦截记录",
    setSelect(R, "sel6", LOG_LABEL[lgv] || "最近 200 条（默认）", LOG_OPTS,
      (lb: string) => cfgEdit("gate_log_limit", LOG_MAP[lb] ?? 200), false),
    "用于排查卡住问题；“不保留”= 不记录", "global", scope));

  // 暂停时长（2026-11-30 boss 需求 3）：时间策略卡片「暂停」按钮的倒计时时长。
  const PAUSE_OPTS = ["5 分钟", "10 分钟", "30 分钟", "1 小时", "2 小时"];
  const PAUSE_BY_LABEL: Record<string, number> = {
    "5 分钟": 5, "10 分钟": 10, "30 分钟": 30, "1 小时": 60, "2 小时": 120,
  };
  const PAUSE_LABEL: Record<number, string> = {
    5: "5 分钟", 10: "10 分钟", 30: "30 分钟", 60: "1 小时", 120: "2 小时",
  };
  const pv = Number(cfgValue("schedule_pause_min", 5, "global"));
  kids.push(setRow(R, "ps1", "暂停时长",
    setSelect(R, "selps", PAUSE_LABEL[pv] || "5 分钟", PAUSE_OPTS,
      (lb: string) => cfgEdit("schedule_pause_min", PAUSE_BY_LABEL[lb] ?? 5), false),
    "时间策略「暂停」的倒计时时长；暂停期间策略失效、回落默认参数", "global", scope));

  return kids;
}

/** 分类「自定义 API」：整卡（参数行 / 必传标记 / 请求预览 / 双模式 / SSRF 防护）。
 *
 *  2026-11-23 从「全局配置」页整体搬出 —— 它本就是一块独立能力，
 *  和通知渠道、超时阈值放在同一个分类里毫无内聚性（boss 反馈的原话是
 *  「模型页签里既含通知、又含自定义 API、还含基本配置」）。
 *
 *  内部逻辑一行未改，只换了容器。它依赖的都是模块级函数
 *  （apiField/apiFill/apiMissingItems/cfgEdit…），没有局部变量耦合，
 *  所以可以整体搬迁而不需要重写。
 */
function customApiCategory(R: any, scope: string, isSession: boolean): any[] {
  const bodyKids: any[] = [];
    const apiMissing = apiMissingItems();
    const apiDup = apiDupKeys();

    // 卡内小工具：字段（标签 + 控件），复用 .qm-set-schedfield 版式
    const apiField = (key: string, label: string, ctrl: any, required?: boolean): any =>
      R.createElement("div", { className: "qm-set-schedfield", key }, [
        R.createElement("span", { className: "qm-set-schedfieldlabel", key: "l" },
          label,
          required ? R.createElement("span", { key: "r", className: "qm-apireq" }, "*") : null),
        ctrl,
      ]);

    // ── 系统字段区块：title / content 锁定不可删 ──
    const sysRow = (name: string, desc: string, tag: string) =>
      R.createElement("div", { className: "qm-apisysrow", key: "sys-" + name }, [
        R.createElement("span", { key: "n", className: "qm-apisysname" }, name),
        R.createElement("span", { key: "d", className: "qm-apisysval" }, desc),
        R.createElement("span", { key: "t", className: "qm-apisystag" }, tag),
      ]);
    const sysBlock = R.createElement("div", { className: "qm-apisysblock", key: "sysblock" }, [
      R.createElement("div", { key: "h", className: "qm-set-schedfieldlabel" },
        "系统字段（自动携带，不可删除）"),
      sysRow("title", "{{title}}", "系统必传"),
      sysRow("content", "{{content}}", "系统必传"),
      R.createElement("div", { key: "tip", className: "qm-set-apinote",
        style: { marginTop: 4 } },
        "另有 {{count}} 题数、{{stamp}} 时间戳、{{token}} 可在参数值中引用。"),
    ]);

    // ── 参数行 ──
    const paramRows = apiDemo.params.map((row, i) => {
      const kBad = !!String(row.key || "").trim() && (!apiKeyValid(row.key) || apiDup.has(i));
      const vBad = row.required && !String(row.value || "").trim();
      return R.createElement("div", {
        key: "prow-" + i,
        className: "qm-apiparamrow" + (vBad ? " miss" : ""),
        "data-qm-api-paramrow": String(i),
      }, [
        R.createElement("input", {
          key: "k", type: "text", className: "qm-apipk" + (kBad ? " bad" : ""),
          value: row.key, placeholder: "参数名",
          "data-qm-api-paramkey": String(i),
          title: apiDup.has(i) ? "参数名重复" :
            (kBad ? "参数名只能包含字母、数字、下划线、点、连字符" : "对方 API 要求的参数名"),
          onChange: (e: any) => {
            apiDemo.params[i].key = e && e.target ? String(e.target.value) : "";
            apiSyncParamsDraft();
            settingsRenderPanel();
          },
        }),
        R.createElement("input", {
          key: "v", type: "text", className: "qm-apipv" + (vBad ? " bad" : ""),
          value: row.value, placeholder: "参数值，可写 {{title}}",
          "data-qm-api-paramvalue": String(i),
          title: vBad ? "必传参数不能为空" : "支持 {{title}} {{content}} {{count}} {{stamp}} {{token}}",
          onChange: (e: any) => {
            apiDemo.params[i].value = e && e.target ? String(e.target.value) : "";
            apiSyncParamsDraft();
            settingsRenderPanel();
          },
        }),
        R.createElement("label", { key: "r", className: "qm-apireqbox",
          title: "勾选后此项为必传，为空时无法发送" }, [
          R.createElement("input", {
            key: "c", type: "checkbox", checked: !!row.required,
            "data-qm-api-paramreq": String(i),
            onChange: (e: any) => {
              apiDemo.params[i].required = !!(e && e.target && e.target.checked);
              apiSyncParamsDraft();
              settingsRenderPanel();
            },
          }),
          "必填",
        ]),
        R.createElement("button", {
          key: "d", type: "button", className: "qm-apidel", title: "删除此行",
          "data-qm-api-paramdel": String(i),
          onClick: () => {
            apiDemo.params.splice(i, 1);
            apiSyncParamsDraft();
            settingsRenderPanel();
          },
        }, "✕"),
      ]);
    });

    const paramTable = R.createElement("div", { key: "ptable" }, [
      R.createElement("div", { key: "head", className: "qm-apiparamhead" }, [
        R.createElement("span", { key: "k", style: { flex: "0 0 34%" } }, "参数名"),
        R.createElement("span", { key: "v", style: { flex: "1 1 auto" } }, "参数值"),
        R.createElement("span", { key: "r", style: { flex: "0 0 44px" } }, "必填"),
        R.createElement("span", { key: "d", style: { flex: "0 0 24px" } }, ""),
      ]),
      ...paramRows,
      R.createElement("button", {
        key: "add", type: "button", className: "qm-apiadd",
        "data-qm-api-paramadd": "1",
        title: "新增一行自定义参数",
        onClick: () => {
          if (apiDemo.params.length >= 20) {
            toast("warning", "最多 20 个自定义参数");
            return;
          }
          apiDemo.params.push({ key: "", value: "", required: false });
          apiSyncParamsDraft();
          settingsRenderPanel();
        },
      }, "+ 新增参数行"),
    ]);

    // ── 请求预览：让用户「看见」最终发出去的 URL 与 body ──
    // US-021（2026-11-23 boss 需求 2）：URL 也支持 {{...}} 插值，
    // 典型用法是 Bark/Server酱 这类「消息内容拼在路径里」的服务，例如
    // https://api.example.com/push/{{title}}/{{content}}（示例已脱敏，
    // 真实测试端点不写入仓库/发布包）
    // 预览里把占位符替换成示例值，并在路径值上做 encode —— 与后端
    // _custom_api_build_request 的口径一致（插值值必须 percent-encode，
    // 否则标题里的空格/斜杠/# 会破坏 URL 结构）。
    const rawUrl = String(apiDemo.url || "").trim();
    const previewUrl = rawUrl
      ? apiFill(rawUrl, Object.fromEntries(
          Object.entries(API_PREVIEW_VALUES).map(([k, v]) => [k, encodeURIComponent(String(v))]),
        ))
      : "（未填请求地址）";
    const urlHasPlaceholder = /\{\{\s*(title|content|count|stamp|token)\s*\}\}/.test(rawUrl);
    let previewBody = "";
    if (apiDemo.mode === "advanced") {
      previewBody = apiFill(String(apiDemo.bodyTpl || ""), API_PREVIEW_VALUES)
        || "（高级模式未填写 body 模板）";
    } else {
      const obj: Record<string, string> = {
        title: API_PREVIEW_VALUES.title,
        content: API_PREVIEW_VALUES.content,
      };
      apiDemo.params.forEach((r) => {
        const k = String(r.key || "").trim();
        if (k) obj[k] = apiFill(String(r.value || ""), API_PREVIEW_VALUES);
      });
      previewBody = JSON.stringify(obj, null, 2);
    }
    const previewNode = R.createElement("div", { key: "preview" }, [
      R.createElement("div", { key: "l1", className: "qm-apipreviewlabel" }, "请求预览"),
      R.createElement("pre", { key: "u", className: "qm-apipreview",
        "data-qm-api-preview": "url" },
        (String(apiDemo.method) === "get_query" ? "GET " : "POST ") + previewUrl),
      // URL 支持占位符插值时的说明（GET/POST 都适用，boss 需求 2）
      urlHasPlaceholder
        ? R.createElement("div", { key: "uptip", className: "qm-set-apinote",
            style: { marginTop: 2, marginBottom: 4 },
            "data-qm-api-urlph": "1" },
            "地址中的占位符已按示例值替换；实际发送时用真实标题/正文（自动 URL 编码）。")
        : null,
      String(apiDemo.method) === "get_query" ? null :
        R.createElement("pre", { key: "b", className: "qm-apipreview",
          "data-qm-api-preview": "body" }, previewBody),
    ]);

    // ── 顶部汇总条：必传缺口一眼可见 ──
    const statusNode = R.createElement("div", {
      key: "status",
      className: "qm-apistatus " + (apiMissing.length ? "miss" : "ok"),
      "data-qm-api-status": apiMissing.length ? "missing" : "ok",
    }, [
      R.createElement("span", { key: "i" }, apiMissing.length
        ? svgIcon(R, "warn", "currentColor", 14)
        : svgIcon(R, "check", "currentColor", 14)),
      R.createElement("span", { key: "t" },
        apiMissing.length
          ? "还缺 " + apiMissing.length + " 项必传参数：" + apiMissing.join("、")
          : "必传项已填齐，可以测试发送"),
    ]);

    // ── 发送测试：必传未齐时置灰并说明缺什么 ──
    const canTest = apiMissing.length === 0 && !!String(apiDemo.url || "").trim();
    const testNode = R.createElement("div", { key: "foot", className: "qm-set-apifoot",
      style: { flexDirection: "column", alignItems: "stretch", gap: 6 } }, [
      R.createElement("div", { key: "btnrow",
        style: { display: "flex", gap: 8, justifyContent: "flex-end" } }, [
        R.createElement("button", {
          key: "test", type: "button",
          className: "qm-set-apitest",
          "data-qm-api-test": "1",
          disabled: !canTest,
          style: canTest ? undefined : { opacity: 0.45, cursor: "not-allowed" },
          title: canTest ? "按当前配置真实发送一次"
            : ("还缺：" + apiMissing.join("、")),
          onClick: () => {
            if (!canTest) return;
            apiTestResult = { ok: true, text: "正在发送…" };
            settingsRenderPanel();
            void (async () => {
              try {
                // 先把本卡的草稿提交，再调测试接口 —— 否则测的是旧配置。
                await cfgSave();
                const resp = await fetch(apiUrl("/question-modal/notify/test"), {
                  method: "POST",
                  headers: authHeaders(),
                  body: JSON.stringify({ channel: "custom_api" }),
                });
                const r: any = await resp.json();
                const ok = !!(r && (r.ok || r.delivered));
                let txt = "";
                if (ok) {
                  txt = "发送成功" + (r && r.http ? "（HTTP " + r.http + "）" : "") +
                    (r && r.elapsed_ms !== undefined ? " · " + r.elapsed_ms + "ms" : "");
                } else {
                  txt = "发送失败：" + ((r && (r.reason || r.error)) || "未知原因");
                }
                apiTestResult = { ok, text: txt };
              } catch (err: any) {
                apiTestResult = { ok: false, text: "发送失败：" + (err && err.message || err) };
              }
              settingsRenderPanel();
            })();
          },
        }, "发送测试"),
      ]),
      apiTestResult
        ? R.createElement("div", {
            key: "res",
            className: "qm-apitestres " + (apiTestResult.ok ? "ok" : "err"),
            "data-qm-api-testresult": apiTestResult.ok ? "ok" : "err",
          }, apiTestResult.text)
        : null,
    ]);

    bodyKids.push(R.createElement("div", {
      className: "qm-set-schedcard qm-set-apicard", key: "apicard",
      "data-qm-api-card": "1",
    }, [
      // 顶行：标题 + 徽标 + 启用开关
      R.createElement("div", { className: "qm-set-schedhead", key: "h" }, [
        R.createElement("span", { key: "t", className: "qm-set-apititle" },
          "自定义 API 通知",
          R.createElement("span", { key: "badge", className: "qm-set-apibadge" }, "自定义渠道")),
        R.createElement("button", {
          type: "button", key: "sw", role: "switch",
          className: "qm-set-apiswitch" + (apiDemo.enabled ? " on" : ""),
          "data-qm-api-switch": "1",
          "aria-checked": apiDemo.enabled ? "true" : "false",
          title: apiDemo.enabled ? "已启用" : "已停用",
          onClick: () => {
            apiDemo.enabled = !apiDemo.enabled;
            cfgEdit("custom_api_enabled", apiDemo.enabled);
            settingsRenderPanel();
          },
        }, R.createElement("span", { className: "qm-set-apiswitchdot", key: "dot" })),
      ]),
      // 图例：必传星号说明（boss 核心诉求的可视化入口）
      R.createElement("div", { key: "legend", className: "qm-apilegend",
        "data-qm-api-legend": "1" },
        "标 ",
        R.createElement("span", { key: "s", className: "qm-apireq" }, "*"),
        " 为必传项，未填写时无法发送测试。"),
      statusNode,
      // URL
      apiField("furl", "请求地址", R.createElement("input", {
        key: "url", type: "text", className: "qm-set-input",
        value: apiDemo.url,
        // 提示可写占位符：GET/POST 都支持（boss 2026-11-23 需求 2）
        placeholder: "https://api.example.com/hook 或 …/{{title}}/{{content}}",
        "data-qm-api-url": "1",
        onChange: (e: any) => {
          apiDemo.url = e && e.target ? String(e.target.value) : "";
          cfgEdit("custom_api_url", apiDemo.url);
          settingsRenderPanel();
        },
      }), true),
      // 请求方法 + Token 位置
      R.createElement("div", { className: "qm-set-schedgrid", key: "g" }, [
        apiField("fmethod", "请求方法", R.createElement("select", {
          key: "method", className: "qm-set-native", value: apiDemo.method,
          "data-qm-api-method": "1",
          onChange: (e: any) => {
            apiDemo.method = e && e.target ? String(e.target.value) : "post_json";
            cfgEdit("custom_api_method", apiDemo.method);
            settingsRenderPanel();
          },
        }, [
          R.createElement("option", { key: "p", value: "post_json" }, "POST（JSON）"),
          R.createElement("option", { key: "g", value: "get_query" }, "GET（query 传参）"),
        ])),
        apiField("ftpos", "Token 位置（可选）", R.createElement("select", {
          key: "tp", className: "qm-set-native", value: apiDemo.tokenPos,
          "data-qm-api-tokenpos": "1",
          onChange: (e: any) => {
            apiDemo.tokenPos = e && e.target ? String(e.target.value) : "none";
            cfgEdit("custom_api_token_pos", apiDemo.tokenPos);
            settingsRenderPanel();
          },
        }, [
          R.createElement("option", { key: "n", value: "none" }, "不携带 token"),
          R.createElement("option", { key: "b", value: "bearer" }, "Authorization: Bearer 头"),
          R.createElement("option", { key: "q", value: "query" }, "query 参数 token=…"),
        ])),
      ]),
      // Token
      apiField("ftoken",
        apiDemo.tokenSet ? "Token（已设置，留空则不修改）" : "Token（可选）",
        R.createElement("input", {
          key: "tk", type: "password", className: "qm-set-input",
          value: apiDemo.token,
          placeholder: apiDemo.tokenSet ? "已保存，留空则不修改" : "选填",
          "data-qm-api-token": "1",
          onChange: (e: any) => {
            apiDemo.token = e && e.target ? String(e.target.value) : "";
            if (apiDemo.token) cfgEdit("custom_api_token", apiDemo.token);
            settingsRenderPanel();
          },
        })),
      // 高级模式开关
      R.createElement("div", { key: "advrow", className: "qm-apiadvrow" }, [
        R.createElement("label", { key: "l", style: { display: "inline-flex",
          alignItems: "center", gap: 4, cursor: "pointer" } }, [
          R.createElement("input", {
            key: "c", type: "checkbox", checked: apiDemo.mode === "advanced",
            "data-qm-api-advmode": "1",
            onChange: (e: any) => {
              apiDemo.mode = (e && e.target && e.target.checked) ? "advanced" : "basic";
              cfgEdit("custom_api_mode", apiDemo.mode);
              settingsRenderPanel();
            },
          }),
          "高级模式（自己写完整 body 模板）",
        ]),
      ]),
      apiDemo.mode === "advanced"
        ? apiField("fbody", "body 模板", R.createElement("textarea", {
            key: "bd", className: "qm-apibody" + (apiMissing.indexOf("body 模板") >= 0 ? " bad" : ""),
            value: apiDemo.bodyTpl,
            placeholder: '{"msgtype":"text","text":{"content":"{{content}}"}}',
            "data-qm-api-body": "1",
            onChange: (e: any) => {
              apiDemo.bodyTpl = e && e.target ? String(e.target.value) : "";
              cfgEdit("custom_api_body", apiDemo.bodyTpl);
              settingsRenderPanel();
            },
          }), true)
        : null,
      // 系统字段（锁） + 自定义参数行（仅基础模式显示参数表）
      sysBlock,
      apiDemo.mode === "advanced" ? null : paramTable,
      previewNode,
      testNode,
    ]));
  return bodyKids;
}
function settingsTabBody(
  R: any, tabIn: string, activeScope?: string, sessData?: any,
  opts?: { modelOptions?: string[]; templateOptions?: string[]; providerGroups?: ProviderGroup[] },
): any {
  // 2026-11-23：页签归一需要就地改写页签名，故复制到可变变量。
  // 入参保持 `tabIn` 不改名，避免影响任何按名引用它的调试/报错信息。
  let tab = tabIn;
  const bodyKids: any[] = [];
  const scope = activeScope === "session" ? "session" : "global";
  const isSession = scope === "session";

  // ── shared value/编辑 helpers ──
  // A row is editable when the CURRENT tab owns it.  With scope-as-tab there
  // is nothing to grey out: 当前会话 shows only overridable keys, 全局默认
  // shows the rest, so every visible control is always live.
  // （分组小标题「作答/分析/行为/杂项」已按用户裁定移除（2026-11-12），
  //   行本身自 explan，无需再分层。）

  // ── option tables（唯一一处标签↔存储值映射）──
  const MODE_BY_LABEL: Record<string, string> = {
    "自动分析": "ai", "只用推荐": "recommend", "人工": "manual",
  };
  const MODE_LABEL: Record<string, string> = {
    ai: "自动分析", recommend: "只用推荐", manual: "人工",
  };
  const SKIP_BY_LABEL: Record<string, string> = {
    "逐题跳过": "per_question", "整卷跳过": "whole",
  };
  const SKIP_LABEL: Record<string, string> = {
    per_question: "逐题跳过", whole: "整卷跳过",
  };
  const SLOW_BY_LABEL: Record<string, number> = {
    "关闭": 0, "30 秒": 30, "60 秒（默认）": 60, "120 秒": 120, "300 秒": 300,
  };
  const SLOW_LABEL: Record<number, string> = {
    0: "关闭", 30: "30 秒", 60: "60 秒（默认）", 120: "120 秒", 300: "300 秒",
  };
  const TO_BY_LABEL: Record<string, number> = {
    "30 秒": 30, "60 秒": 60, "120 秒（默认）": 120, "300 秒": 300, "600 秒": 600,
  };
  const TO_LABEL: Record<number, string> = {
    30: "30 秒", 60: "60 秒", 120: "120 秒（默认）", 300: "300 秒", 600: "600 秒",
  };
  const POS_BY_LABEL: Record<string, string> = { "选项左侧": "left", "选项右侧": "right" };
  const POS_LABEL: Record<string, string> = { left: "选项左侧", right: "选项右侧" };
  const STY_BY_LABEL: Record<string, string> = { "矩形描边": "rect", "圆角填充": "round" };
  const STY_LABEL: Record<string, string> = { rect: "矩形描边", round: "圆角填充" };
  const WAIT_BY_LABEL: Record<string, number> = {
    "30 秒": 30, "60 秒": 60, "120 秒": 120, "180 秒（默认）": 180,
    "300 秒": 300, "600 秒": 600,
  };
  const WAIT_LABEL: Record<number, string> = {
    30: "30 秒", 60: "60 秒", 120: "120 秒", 180: "180 秒（默认）",
    300: "300 秒", 600: "600 秒",
  };

  const tplOpts: string[] = ((opts && opts.templateOptions) || []) as string[];
  const modelOpts: string[] = ((opts && opts.modelOptions) || []) as string[];
  const groups: ProviderGroup[] = ((opts && opts.providerGroups) || []) as ProviderGroup[];

  // 模板下拉的选项：value 是模板 id（存这个），label 是人类可读的名称。
  // 只显示 id 会出现「builtin-default」这种用户看不懂的值。
  // 放在两个作用域分支之外，会话页与全局页共用同一份。
  const tplChoices: any[] = tplOpts.map((id: string) => {
    const t = settingsState.templates.filter((x: any) => String(x.id) === String(id))[0];
    return { value: id, label: (t && (t.name || t.id)) || id };
  });

  // ═══════════════════ 当前会话 ═══════════════════
  // Only the four overridable keys.  Inherited values are SHOWN (so the page is
  // never blank) and editing one creates the override for this chat.
  // ══════════════════════════════════════════════════════════════════
  // 页签归一（2026-11-23 架构重构，最小侵入版）
  // ══════════════════════════════════════════════════════════════════
  //
  // 顶层页签从 6 个收敛为 3 个（时间策略 / 运行参数 / 问卷清理）。
  //
  // 关键约束：**旧分支一律保留、不改一行**。它们内部逻辑经过多轮实测，
  // 直接改写风险远大于收益。做法是把旧页签名「折」成新的 (tab, sub) 组合：
  //
  //     session / default  →  run · default     （两页合并 = 统一配置）
  //     global             →  run · model       （全局行为项）
  //     prompt             →  run · prompt      （模板库）
  //
  // 于是 `tab` 变量在进入旧分支前已被替换为折后值，旧分支里
  // `tab === "session"` 之类的判断自然不再命中 —— 取而代之的是下面
  // 新增的 `run · <sub>` 分支，它们复用同一批渲染原语与渲染器。
  //
  // 为什么用 let 而不是新变量：旧分支遍布整个函数体（约 1100 行），
  // 逐个改名等于重写；就地改写入参变量的值是最小改动面。
  // subKey 归一：已废弃的分类 key（model）必须映射到新 key。
  // 否则 settingsState.runSub 里残留的旧值会让用户落在一个不存在的分类上
  // 看到空白（与 tab 归一是同一个道理：绝不静默落到无效值）。
  const rawSub = settingsState.runSub || "default";
  const subKey = RUN_SUB_ALIAS[rawSub] || rawSub;
  if (tab === "session" || tab === "default") {
    tab = "run";
  } else if (tab === "global") {
    tab = "run";
  } else if (tab === "prompt") {
    tab = "run";
  }

  // 运行参数的子页签条（只在 run 页签渲染）。
  if (tab === "run") {
    bodyKids.push(R.createElement("div", {
      className: "qm-set-subtabs", key: "subtabs", "data-qm-runs-sub": subKey,
    }, RUN_SUBTABS.map((s, i) => {
      const n = s.key === "param-sets" ? settingsState.libs.paramSets.length
        : s.key === "notify-profiles" ? settingsState.libs.notifyProfiles.length
        : s.key === "prompt" ? settingsState.templates.length
        : 0;
      const kids: any[] = [s.label];
      if (n) kids.push(R.createElement("span", { key: "n", className: "n" }, String(n)));
      return R.createElement("button", {
        key: "st" + i, type: "button",
        className: "qm-set-subtab" + (subKey === s.key ? " qm-set-subtabon" : ""),
        "data-qm-runs-sub-btn": s.key,
        onClick: () => { settingsState.runSub = s.key; settingsRenderPanel(); },
      }, kids);
    })));
  }

  // ═══════════════════ 时间策略（新）═══════════════════
  if (tab === "schedule") {
    bodyKids.push(...tsTabBody(R));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 问卷参数组（新）═══════════════════
  if (tab === "run" && subKey === "param-sets") {
    bodyKids.push(...paramSetsBody(R, { groups, tplChoices, tplOpts }));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 通知配置（新）═══════════════════
  if (tab === "run" && subKey === "notify-profiles") {
    bodyKids.push(...notifyProfilesBody(R));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 默认参数 ═══════════════════
  //
  // 落到这里说明 sub=default：继续走下面的旧 `default` 分支逻辑？
  // 不行 —— 旧分支已被折掉。这里直接渲染，复用 MODE_ROWS_DEFAULT
  // 定义表（读全局作用域），与旧默认页逐项等价。
  if (tab === "run" && subKey === "default") {
    bodyKids.push(R.createElement("div", {
      className: "qm-set-schednote", key: "notedef", "data-qm-runs-note": "default",
    }, [
      R.createElement("div", { key: "t", className: "qm-set-schednotetitle" },
        "默认参数的生效时机"),
      R.createElement("div", { key: "d", className: "qm-set-schednotedesc" },
        "所有时间策略都未命中时使用这份参数。它是全局唯一的一份配置，"
        + "对全部会话生效（不再区分会话级与默认级）。"),
    ]));
    const defMode2 = String(cfgValue("mode", "manual", "global"));
    bodyKids.push(...renderSettingRows(R, MODE_ROWS_DEFAULT, {
      scope, currentMode: defMode2,
      modeLabel: MODE_LABEL, modeByLabel: MODE_BY_LABEL,
      groups, tplChoices, tplOpts,
      explicitEmptyModel: cfgExplicitEmpty("model_id"),
      edit: cfgEdit,
    }));
    // ── 通知方式引用（2026-12-12 boss 需求）────────────────────────
    //
    // 默认参数直接引用「运行参数 › 通知配置」里命名好的通知配置：
    // 选中即用该配置的 pc/bg 接管下方「通知渠道」两行；不选则沿用两行。
    // 选项列表来自 /libs 的窄口径结果（首屏随 effective-config 一并下发）。
    const npLib = settingsState.libs.notifyProfiles || [];
    const npCur = String(cfgValue("notify_profile_id", "", "global") || "");
    const npChoices: any[] = [
      { value: "", label: "关闭（不通知）" },
    ].concat(npLib.map((np: any) => ({
      value: String(np.id || ""),
      label: String(np.name || np.id || "未命名通知配置"),
    })));
    // 引用的配置可能已被 force 删除：保留一个只读占位，避免下拉「跳到首项」
    // 让用户误以为选择还在。
    if (npCur && !npChoices.some((o: any) => o.value === npCur)) {
      npChoices.push({
        value: npCur, label: "（引用已失效：" + npCur + "）",
      });
    }
    bodyKids.push(setRow(
      R, "np1", "通知方式引用",
      setSelect(R, "selnp", npCur, npChoices,
        (val: string) => cfgEdit("notify_profile_id", val)),
      "通知方式引用「通知配置」中已配置的通知策略"
        + (npLib.length ? "" : "（当前暂无）"),
      "global", scope, false,
    ));
    // ═══════ 子代理说明（2026-11-26：并入默认参数，不单独页签）═══════
    // 子代理不允许其它模式、无可配置项，故只保留一段说明文案。
    bodyKids.push(R.createElement("div", {
      key: "subagent-note", className: "qm-set-subagent",
      "data-qm-subagent-panel": "true",
      style: { marginTop: 16, borderTop: "1px solid var(--app-border,#e5e7eb)",
        paddingTop: 14 },
    }, [
      R.createElement("div", {
        key: "t", className: "qm-set-schednotetitle",
      }, "子代理问卷"),
      R.createElement("div", {
        key: "d", className: "qm-set-schednotedesc",
      }, "子代理会话中的问卷固定「只用推荐」，服务端自动作答，不阻塞任务、不可配置。"),
    ]));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 备份恢复（2026-11-25）═══════════════════
  if (tab === "run" && subKey === "backup") {
    // setTimeout 脱离当前 React 渲染调用栈 —— 绝不能在 render 期同步发请求
    // 又同步 render（那会造成无限递归 → 浏览器卡死）。loaded/busy 双重防重入。
    if (!settingsState.cfgBackup.loaded && !settingsState.cfgBackup.busy) {
      setTimeout(() => { void cfgBackupRefresh(); }, 0);
    }
    bodyKids.push(...cfgBackupBody(R));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 自定义 API（新，2026-11-23 拆分）═══════════════════
  //
  // 原来它藏在「模型」分类里。自定义 API 是一整块独立能力（参数行 /
  // 必传标记 / 请求预览 / 双模式 / SSRF 防护），与通知渠道、超时阈值
  // 没有任何内聚性，所以单独成类。
  if (tab === "run" && subKey === "custom-api") {
    bodyKids.push(...customApiCategory(R, scope, isSession));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 行为参数（新，2026-11-23 拆分）═══════════════════
  if (tab === "run" && subKey === "behavior") {
    bodyKids.push(...behaviorCategory(R, scope));
    return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
  }
  // ═══════════════════ 运行参数 › 提示词 ═══════════════════
  //
  // 通过临时把 tab 改回旧键复用既有分支 —— 模板编辑器（含未受控输入、
  // 内建模板只读等细节）体量大且刚验证过，重写不划算。
  if (tab === "run" && subKey === "prompt") {
    tab = "prompt";
  }

  if (tab === "session") {
    // US-023（2026-11-23）：这 5 行原先与「默认模式」页各写一份，现改为
    // 共用 MODE_ROWS_SESSION 定义表 + renderSettingRows 渲染器。
    // 显隐规则不变（2026-11-13 q1 澄清）：「只用推荐」隐藏 4 行分析项。
    // 说明文字保持不变；模型行的三态来源说明（跟随中/显式设空）由渲染器
    // 依据 explicitEmptyModel 动态给出，与原实现等价。
    const sessMode = String(cfgValue("mode", "manual"));
    bodyKids.push(...renderSettingRows(R, MODE_ROWS_SESSION, {
      scope, currentMode: sessMode,
      modeLabel: MODE_LABEL, modeByLabel: MODE_BY_LABEL,
      groups, tplChoices, tplOpts,
      explicitEmptyModel: cfgExplicitEmpty("model_id"),
      edit: cfgEdit,
    }));


    // sesshint 说明文字已按用户裁定移除（2026-11-04）。
    // 「清空本会话覆盖」按钮已按用户裁定移除（2026-11-12）：右上角作用域
    // 选择器改为手动选择后，该按钮语义冗余；后端 /session-prefs/clear 保留。

  // ═══════════════════ 默认配置 / 全局配置（都写全局磁盘值）═══════════════════
  // 2026-11-04 拆页（用户裁定）：按功能性质分两页 —
  //   default =「默认配置」：作答 + 分析的行为项
  //   global  =「全局配置」：显示类纯展示项 + 杂项（等待阈值/拦截记录）
  // 两页都 POST /prefs 写全局；拆的只是展示，不是作用域。
  } else if (tab === "global" || tab === "default") {
    const isDefaultsTab = tab === "default";
    if (isDefaultsTab) {
    // US-023（2026-11-23）：这 5 行原先与「会话模式」页各写一份，现改为
    // 共用 MODE_ROWS_DEFAULT 定义表 + renderSettingRows 渲染器。两页差异
    // （行 id / itemScope / 开关 key / 模型行说明 / 读值作用域）全部由定义
    // 表参数表达，渲染出的 DOM 与原实现逐项等价。
    // 显隐规则不变（q1 澄清）：「只用推荐」隐藏 4 行分析项。
    const defMode = String(cfgValue("mode", "manual", "global"));
    bodyKids.push(...renderSettingRows(R, MODE_ROWS_DEFAULT, {
      scope, currentMode: defMode,
      modeLabel: MODE_LABEL, modeByLabel: MODE_BY_LABEL,
      groups, tplChoices, tplOpts,
      explicitEmptyModel: cfgExplicitEmpty("model_id"),
      edit: cfgEdit,
    }));


    } else {
    // ── 全局配置页（显示类 + 杂项）──
    // ──「显示」节已按用户裁定移除（2026-11-04）：这些项固定为当前磁盘值，
    //   不再暴露配置入口（badge_position/left、badge_style/round、
    //   highlight_recommended/off、auto_number_options/on、fallback_title/on）。──

    // 2026-11-23 二次拆分（boss 反馈「模型页签混装」）：
    // 通知渠道 / 自定义 API / 超时阈值拦截记录 已各自独立成分类
    // （notify-profiles / custom-api / behavior），本分支不再渲染它们。
    // 保留这个空壳是为了让旧 'global' 页签键仍然有地方落，而不是白屏。
    }   // ── end else（全局配置页内容）──

  // ═══════════════════ 提示词 ═══════════════════
  } else if (tab === "prompt") {
    // The list is whatever the server returns — same source as the 分析页
    // template dropdown, so a template added here appears there too.
    const tpls = settingsState.templates;
    const editing = settingsState.tplEdit;

    bodyKids.push(setRow(R, "p0", "模板库共享范围",
      R.createElement("span", { className: "qm-set-static" }, "所有会话共用同一套模板"),
      "模板的增删改对全部会话立即生效；具体选用哪套模板按会话独立", "global", scope));

    if (!tpls.length) {
      bodyKids.push(R.createElement("div", { className: "qm-set-sessempty", key: "e" },
        "模板库为空（或尚未加载）"));
    } else {
      bodyKids.push(R.createElement("div", { className: "qm-set-list", key: "list" },
        tpls.map((r: any, i: number) => {
          const isBuiltin = !!r.builtin;
          // 描述只做预览：去掉 Markdown 记号（**加粗**、# 标题、`代码`），
          // 压缩空白，再按长度截断并显式加省略号——否则会出现
          // 「把六步**写在 reasoni」这种半截 Markdown 残片。
          const rawDesc = String(r.note || r.desc || "").trim()
            || String(r.system || r.system_prompt || r.prompt || "");
          const cleanDesc = rawDesc
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/[#*_`>]/g, "")
            .replace(/\s+/g, " ")
            .trim();
          const desc = cleanDesc.length > 90
            ? cleanDesc.slice(0, 90) + "…"
            : cleanDesc;
          return R.createElement("div", { className: "qm-set-item", key: "i" + i }, [
            R.createElement("div", { className: "qm-set-itemhead", key: "h" }, [
              R.createElement("span", { className: "qm-set-itemname", key: "n" },
                String(r.name || r.id)),
              R.createElement("span", {
                className: "qm-set-tag" + (isBuiltin ? " qm-set-tagbuiltin" : ""), key: "g",
              }, isBuiltin ? "内置" : "自定义"),
              R.createElement("span", { className: "qm-set-itemspacer", key: "sp" }),
              // 每行自带操作：内置模板可「编辑」（同 id 覆盖，可删除回滚），
              // 但不可「删除」——删除按钮对内置项置灰。
              R.createElement("button", {
                type: "button", className: "qm-set-mini", key: "ed",
                "data-qm-tpl-edit": String(r.id),
                onClick: () => { tplStartEdit(String(r.id)); },
              }, "编辑"),
              R.createElement("button", {
                type: "button",
                className: "qm-set-mini" + (isBuiltin ? " qm-set-minidis" : ""), key: "del",
                "data-qm-tpl-del": String(r.id),
                disabled: isBuiltin,
                title: isBuiltin ? "内置模板不可删除（可编辑覆盖，删除后恢复出厂）" : "删除模板",
                onClick: () => { if (!isBuiltin) void tplDelete(String(r.id)); },
              }, "删除"),
            ]),
            R.createElement("div", { className: "qm-set-itemdesc", key: "d" }, desc),
          ]);
        })));
    }

    // 工具栏不再塞 scope 标签：上面「模板库共享范围」那一行已经标明是全局，
    // 在这里再放一个孤立标签只会变成一个看不懂的空方块。
    bodyKids.push(R.createElement("div", { className: "qm-set-toolbar", key: "tb" }, [
      R.createElement("button", {
        type: "button", className: "qm-set-btn qm-set-btnnew", key: "new",
        "data-qm-tpl-new": "1",
        onClick: () => { tplStartNew(); },
      }, "＋ 新建模板"),
    ]));

    // ── 编辑器（新建 / 编辑共用）──
    if (editing) {
      // UNCONTROLLED on purpose.
  // The panel repaints via ReactDOM.render (whole tree).  A controlled input
  // whose value comes from that state loses keystrokes: every repaint replaces
  // the node mid-typing and the textarea's DOM value is what the user sees,
  // while `state` keeps the pre-typing value — which shows up as "the field
  // has text but the save says it is empty".  `defaultValue` + onChange-to-state
  // keeps typing native and still captures the value for the save.
  const field = (label: string, key: string, multi: boolean, rows: number, ph: string) =>
        R.createElement("div", { className: "qm-set-field", key: "f-" + key }, [
          R.createElement("div", { className: "qm-set-fieldlabel", key: "l" }, label),
          multi
            ? R.createElement("textarea", {
                key: "c", className: "qm-set-textarea", rows,
                "data-qm-tpl-field": key,
                placeholder: ph,
                value: String((settingsState.tplEdit as any)?.[key] || ""),
                onChange: (e: any) => tplEditField(key, e && e.target ? e.target.value : ""),
              })
            : R.createElement("input", {
                key: "c", className: "qm-set-input",
                "data-qm-tpl-field": key,
                placeholder: ph,
                value: String((settingsState.tplEdit as any)?.[key] || ""),
                onChange: (e: any) => tplEditField(key, e && e.target ? e.target.value : ""),
              }),
        ]);

      // key 只随「编辑哪个模板」变化（不随输入变化）：切换目标时整块重建，
      // 输入过程中不会重挂载，受控 value 与 state 才能保持一致。
      bodyKids.push(R.createElement("div", {
        className: "qm-set-editor", key: "ed-" + (editing.id || "new"),
      }, [
        R.createElement("div", { className: "qm-set-editortitle", key: "t" },
          editing.id ? ("编辑模板：" + (editing.name || editing.id)) : "新建模板"),
        field("模板名称", "name", false, 0, "如：简短结论版"),
        field("系统提示词", "system_prompt", true, 6,
          "必须包含 choice / reasoning / JSON 的返回契约（服务端会校验）"),
        field("用户提示词模板", "user_prompt", true, 5,
          "可用占位符：{question} {options} {context} {title} {index} {total} {type} {showIf}"),
        R.createElement("div", { className: "qm-set-editorbtns", key: "b" }, [
          R.createElement("button", {
            type: "button", className: "qm-set-btn qm-set-btnprimary",
            key: "save", "data-qm-tpl-save": "1",
            disabled: !!settingsState.tplBusy,
            onClick: () => { void tplSave(); },
          }, settingsState.tplBusy ? "保存中…" : "保存"),
          R.createElement("button", {
            type: "button", className: "qm-set-btn", key: "cancel",
            "data-qm-tpl-cancel": "1",
            onClick: () => { tplCancelEdit(); },
          }, "取消"),
        ]),
      ]));
    }

  // ── 旧「时段调度」演示分支已删除（2026-11-23）──
  //
  // US-007 的实现是**纯 UI 演示**（示例数据、不接后端、不落盘），
  // 页面底部还明写「本版不接后端，修改不会保存」。时间策略上线后
  // 它在前面就被新分支 return 掉了，永远走不到 —— 属死代码。
  // 按「别留假代码」纪律整段删除，而不是留着装作还能用。
  // 相关样式（.qm-set-sched*）保留：通知/API 分类仍在复用其中一部分。
  } else if (tab === "stale") {
    // ═══════════════ 挂起清理（2026-11-15 新增）═══════════════
    //
    // 只读扫描 → 逐条列出 → 两个动作分开给（用户裁定）：
    //   · 释放       = 让插件不再认为它在等人（永远可做）
    //   · 终止会话   = 兜底，让宿主 chat 真正停下（多数情况无对象，如实置灰）
    //
    // 阈值不再固定 30 分钟：由生效设置 `release_after_sec` 决定
    // （0 = 关闭，永不自动释放）。低于阈值的问卷巡检自己会处理，
    // 需要人工介入的是「已超阈值」那一组。
    //
    //  `threshold === null` 表示**还没取到**（首帧/扫描未完成），
    //    绝不能渲染成 0 —— 那会显示"已关闭自动释放"的假象。
    const st = settingsState.stale;
    const rows = (st && st.rows) || [];
    const exceeded = (st && st.exceeded) || [];
    const within = (st && st.within) || [];
    // 性质二分（2026-11-18 boss 裁定）：后端已按 has_live_future 切好两组；
    // 兜底按 nature 字段过滤，保证字段缺失时不至于两区全空、漏掉任何一行。
    const blocking: any[] = ((st && st.blocking) || []).length
      ? st.blocking : rows.filter((r: any) => r && r.nature === "blocking");
    const residual: any[] = ((st && st.residual) || []).length
      ? st.residual : rows.filter((r: any) => r && r.nature !== "blocking");
    // 批量释放只作用于「阻塞 ∩ 已超阈值」：观察期内的可能正被作答（D10）。
    const blockingExceeded: any[] = blocking.filter(
      (r: any) => r && exceeded.some(
        (e: any) => e.tool_call_id === r.tool_call_id));
    const thr = st ? st.threshold : null;
    const thrText = staleThresholdText(thr);
    const thrDisabled = thr !== null && thr <= 0;
    const allDisabled = !!(st && (st.busy || st.thrBusy))
      || blockingExceeded.length === 0 || thrDisabled;
    const cleanupDisabled = !!(st && (st.busy || st.thrBusy))
      || residual.length === 0;

    bodyKids.push(R.createElement("div", {
      className: "qm-set-stalehead", key: "sh",
    }, [
      // ── 自动释放设置（P1-a）──────────────────────────────
      // ★ 2026-11-17（REQ-2026-0072 REQ-003 / TASK-007）：**改成草稿模式**。
      //
      //   改前是「改即保存」（下拉一变就 POST /prefs），而底部「保存」按钮
      //   绑的是 `cfgSave()` —— 它只读 `settingsState.draft`，这一页从不写
      //   draft，于是底部按钮**纯属摆设**，点下去还显示保存成功。
      //   这比"没加载"更能骗人（boss 报的「无保存」就是这么来的）。
      //
      //   改后与其它页签一致：下拉只改草稿，底部「保存」真正落盘。
      //
      // ★ 结构沿用全局配置页的 `.qm-set-row`（label 弹性列 + 控件 auto 列右对齐），
      //   不自己拼 flex。2026-11-15 用户反馈「挂起超时自动释放：这个文字与
      //   整体文字不一致」——上一版这里用了表格行网格 + 行内 fontSize:11px，
      //   既被窄列挤成两行，字号又与其它设置项（14px 标签 / 12px 说明）不符。
      R.createElement("div", {
        className: "qm-set-row qm-set-stalerowset", key: "thr",
      }, [
        R.createElement("div", { className: "qm-set-rowlabel", key: "l" }, [
          R.createElement("span", { key: "t" }, "问卷阻塞超时自动释放"),
          R.createElement("span", { className: "qm-set-rownote", key: "n" },
            thrDisabled
              ? "当前已关闭：挂起的问卷不会被自动释放"
              : `静默超过 ${thrText} 仍无进展时，由后台自动释放`),
        ]),
        R.createElement("div", { className: "qm-set-rowctl", key: "c" },
          R.createElement("select", {
            "data-qm-stale-threshold": "1",
            className: "qm-set-input",
            disabled: !!(st && st.thrBusy),
            value: thr === null ? "" : String(thr),
            onChange: (e: any) => {
              const v = Number(e.target.value);
              // 写草稿（等底部「保存」落盘），不再即时 POST。
              // draft 值是「用户此刻的选择」，threshold 同步更新只为让
              // 上方说明文案立刻反映选择，不代表已经生效。
              settingsState.draft.release_after_sec = v;
              settingsState.stale.threshold = v;
              settingsState.stale.msgKind = "";
              settingsState.stale.msg =
                "已选择「" + staleThresholdText(v) + "」，点下方「保存」后生效";
              settingsRenderPanel();
            },
          }, [
            // 未取到时不渲染任何具体档位，避免默认高亮误导
            thr === null
              ? R.createElement("option", { key: "na", value: "" }, "加载中…")
              : null,
            R.createElement("option", { key: "0", value: "0" }, "关闭（不自动释放）"),
            R.createElement("option", { key: "1800", value: "1800" }, "30 分钟（默认）"),
            R.createElement("option", { key: "3600", value: "3600" }, "1 小时"),
            R.createElement("option", { key: "14400", value: "14400" }, "4 小时"),
            R.createElement("option", { key: "28800", value: "28800" }, "8 小时"),
          ])),
      ]),
      // 关闭状态必须醒目：代价是会话可能永久 409，只能在本页手动释放。
      //
      // ★ 分工（2026-11-15 改）：上一版这里、下方 hint、以及操作后的绿条
      //   **三处都在说"已关闭自动释放"**，同一句话重复三遍，把真正的信息
      //  （该怎么办）淹没了。现在只保留这一处橙色警示承担"状态 + 后果"，
      //   下方 hint 只讲通用说明（怎么做），不再重复状态。
      thrDisabled
        ? R.createElement("div", {
            className: "qm-set-stalenote", key: "off",
            "data-qm-stale-off": "1",
            style: { fontSize: "12px", lineHeight: "1.6",
                     padding: "8px 12px", borderRadius: "6px",
                     background: "rgba(230,126,34,.1)",
                     borderLeft: "3px solid #e67e22",
                     color: "var(--app-text-primary,#1e293b)" },
          }, "已关闭自动释放：挂起问卷会一直保留，对应会话发新消息会持续 409，"
             + "需在本页手动释放。")
        : null,
      R.createElement("div", { className: "qm-set-stalehint", key: "h" },
        "挂起问卷会让对应会话一直处于「等待作答」状态（发新消息会 409）。"
        + "先扫描、再按需释放；「终止会话」仅在问卷仍真正挂着时才有对象。"),
      R.createElement("div", { className: "qm-set-stalebtns", key: "b" }, [
        R.createElement("button", {
          type: "button", className: "qm-set-btn", key: "scan",
          "data-qm-stale-scan": "1",
          disabled: !!(st && st.busy),
          onClick: () => { void staleScan(); },
        }, (st && st.busy) ? "扫描中…" : "扫描"),
        R.createElement("button", {
          type: "button", className: "qm-set-btn qm-set-btnprimary", key: "all",
          "data-qm-stale-release-all": "1",
          // ★ 只作用于「阻塞 ∩ 已超阈值」：观察期内的问卷很可能正被另一个
          //   标签页作答，批量释放等于替用户交卷（boss 裁定 D10）。
          disabled: allDisabled,
          title: thrDisabled
            ? "自动释放已关闭，请逐条释放"
            : blockingExceeded.length
              ? `释放全部 ${blockingExceeded.length} 条已超阈值的阻塞问卷`
                + `（观察期内 ${within.length} 条不参与）`
              : "当前没有已超阈值的阻塞问卷",
          onClick: () => { void staleReleaseAll(); },
        }, blockingExceeded.length
          ? `全部释放（阻塞·已超阈值 ${blockingExceeded.length} 条）`
          : "全部释放"),
        R.createElement("button", {
          type: "button", className: "qm-set-btn", key: "cleanup",
          "data-qm-stale-cleanup-all": "1",
          // 残留 = agent 已不在等待，清理是纯收尾、无副作用，可整批执行。
          disabled: cleanupDisabled,
          title: residual.length
            ? `清理全部 ${residual.length} 条残留问卷（仅收尾状态，无副作用）`
            : "当前没有可清理的残留问卷",
          onClick: () => { void staleCleanupAll(); },
        }, residual.length
          ? `全部清理（残留 ${residual.length} 条）`
          : "全部清理"),
      ]),
    ]));

    if (st && st.msg) {
      bodyKids.push(R.createElement("div", {
        className: "qm-set-stalemsg", key: "sm",
        "data-qm-stale-msg": st.msgKind || "info",
      }, st.msg));
    }

    if (st && st.scanned && rows.length === 0) {
      bodyKids.push(R.createElement("div", {
        className: "qm-set-staleempty", key: "se", "data-qm-stale-empty": "1",
      }, "没有挂起的问卷。"));
    }

    // 还没扫过：给出明确指引，否则页签是一片空白，用户不知道要不要点。
    if (!st || !st.scanned) {
      if (!(st && st.msg)) {
        bodyKids.push(R.createElement("div", {
          className: "qm-set-staleempty", key: "sn", "data-qm-stale-idle": "1",
        }, "点「扫描」列出挂起的问卷。"));
      }
    }

    if (rows.length) {
      // ── 性质二分分区（2026-11-18 boss 裁定）────────────────────
      //
      //  正在阻塞会话 = has_live_future（agent 真在等作答）：
      //    「释放」会唤醒对应会话继续运行；「终止会话」是兜底。
      //  异常残留 = agent 已不在等待（孤儿/无句柄/已 done）：
      //    只给「清理残留」（纯收尾，无副作用），不给「终止会话」。
      // 阈值分组（已超阈值/观察期内）降级为行内小标签保留，不丢信息。
      // 每区独立分页（每页 5 条），页码越界夹紧，扫描/清理后重置。
      const PAGE_SIZE = 5;
      const exIds: Record<string, boolean> = {};
      exceeded.forEach((r: any) => { exIds[r.tool_call_id] = true; });

      // 归属列点击复制完整会话 UUID（boss 2026-11-18：UUID 显示不全、
      // 需要拿完整值去定位会话）。写剪贴板后给 1.6s 的「已复制」反馈。
      const copySessionId = (sid: string, tcid: string) => {
        if (!sid) return;
        const done = () => {
          settingsState.stale.copied = tcid;
          settingsRenderPanel();
          setTimeout(() => {
            if (settingsState.stale.copied === tcid) {
              settingsState.stale.copied = "";
              settingsRenderPanel();
            }
          }, 1600);
        };
        try {
          const nav: any = (typeof navigator !== "undefined") ? navigator : null;
          if (nav && nav.clipboard && nav.clipboard.writeText) {
            nav.clipboard.writeText(sid).then(done, done);
          } else {
            const ta = document.createElement("textarea");
            ta.value = sid;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
            done();
          }
        } catch (_) { done(); }
      };

      // 卡片化（2026-11-19 boss 反馈：表格 4 列太拥挤、标题/会话 ID 展示不全）：
      // 每条问卷一张卡片，标题完整换行，会话/问卷 ID 完整展示，操作按钮在卡底。
      const renderCard = (r: any, kind: string) => {
        const canTerm = !!r.terminable;
        const isExceeded = !!exIds[r.tool_call_id];
        const isBlocking = kind === "blocking";
        // 观察期内的释放是"替人交卷"，必须二次确认 + 标出正在作答。
        // 用与既有代码一致的防御式写法：宿主环境未必有 window.confirm
        // （非浏览器/被禁用的沙箱里它会 undefined），裸调用会抛 TypeError。
        const askConfirm = () => {
          if (typeof window === "undefined"
              || typeof window.confirm !== "function") return;
          const tail = r.has_live_subscriber
            ? "，且**正在被其他页面作答**" : "";
          const ok = window.confirm(
            `该问卷仍在观察期内（已挂起 ${r.idle_text}，阈值 ${thrText}）${tail}。\n\n`
            + "强制释放等于替用户交卷，其正在填写的内容将丢失。确定继续？");
          if (ok) void staleRelease([r.tool_call_id]);
        };
        const copied = !!(st && st.copied) && st.copied === r.tool_call_id;
        // epoch 秒 → 本地时间；0/None 如实显示 "-"
        const fmtTime = (v: any) => {
          const n = Number(v);
          if (!v || !isFinite(n) || n <= 0) return "-";
          try { return new Date(n * 1000).toLocaleString(); } catch (_) { return "-"; }
        };
        const meta = (key: string, label: string, value: any, props?: any) =>
          R.createElement("div", { className: "qm-set-stalemetaitem", key }, [
            R.createElement("span", {
              className: "qm-set-stalemetalabel", key: "l",
            }, label),
            R.createElement("span", {
              className: "qm-set-stalemetavalue", key: "v", ...(props || {}),
            }, value),
          ]);
        return R.createElement("div", {
          className: "qm-set-stalecard", key: r.tool_call_id + ":" + kind,
          "data-qm-stale-row": r.tool_call_id,
          "data-qm-stale-nature": kind,
          "data-qm-stale-group": isExceeded ? "exceeded" : "within",
        }, [
          R.createElement("div", { className: "qm-set-stalecardhead", key: "h" }, [
            R.createElement("span", { className: "qm-set-stalecardtitle", key: "t" },
              r.title || "(无标题)"),
            // 把「它是什么性质/为什么没被自动释放」直接写在卡上，省得翻日志。
            R.createElement("span", { className: "qm-set-staletag", key: "g" },
              r.reason_code === "orphan-no-pending" ? "孤儿·无待答记录"
                : r.reason_code === "orphan-future-dead" ? "孤儿·唤醒已失效"
                : r.reason_code === "no-future" ? "无唤醒句柄"
                : r.reason_code === "future-done" ? "已结束未收尾"
                : isExceeded ? "已超阈值" : "观察期内"),
            // 正在被作答 —— 这是"不能批量释放"的直接依据，必须可见。
            r.has_live_subscriber
              ? R.createElement("span", {
                  className: "qm-set-staletag", key: "sub",
                  "data-qm-stale-live": "1", style: { color: "#e67e22" },
                }, "正在作答")
              : null,
            r.in_flight
              ? R.createElement("span", {
                  className: "qm-set-staletag", key: "fl",
                }, "模型分析中")
              : null,
          ]),
          R.createElement("div", { className: "qm-set-stalecardmeta", key: "m" }, [
            meta("agent", "归属", r.agent_id || "-"),
            // 会话 ID：卡片有空间，完整展示（不再截断），点击复制交互保留。
            meta("sid", "会话 ID",
              copied ? "✓ 会话 ID 已复制" : (r.session_id || "-"), {
                title: copied ? "已复制到剪贴板"
                  : (r.session_id ? "点击复制完整会话 ID：" + r.session_id : ""),
                style: r.session_id ? {
                  cursor: "pointer", textDecoration: "underline dotted",
                  color: copied ? "#16a34a" : undefined,
                } : undefined,
                "data-qm-stale-copy": r.tool_call_id,
                onClick: () => {
                  copySessionId(String(r.session_id || ""), r.tool_call_id);
                },
              }),
            meta("tcid", "问卷 ID", r.tool_call_id || "-"),
            meta("idle", "挂起时长", r.idle_text || "-"),
            meta("created", "发起时间", fmtTime(r.created_at)),
            meta("mode", "作答模式", r.mode || "-"),
          ]),
          R.createElement("div", { className: "qm-set-stalecardfoot", key: "f" }, [
            // 2026-11-25 boss 需求：新标签页打开该阻塞会话页面。
            // 后端扫描行已带 chat_id（session_id+agent_id 解析出的 chat UUID，
            // 宿主会话页 URL = /chat/<uuid>）。解析不到时置灰并说明，绝不瞎猜 URL。
            R.createElement("button", {
              type: "button", className: "qm-set-mini", key: "openchat",
              "data-qm-stale-openchat": r.tool_call_id,
              disabled: !r.chat_id,
              title: r.chat_id
                ? "在新标签页打开该会话（/chat/" + r.chat_id + "）"
                : "该记录解析不到会话 UUID，无法打开会话页",
              onClick: () => {
                if (!r.chat_id) return;
                try {
                  const url = location.origin + "/chat/" + encodeURIComponent(r.chat_id);
                  const w = window.open(url, "_blank", "noopener,noreferrer");
                  if (!w) toast("warning", "浏览器拦截了新标签页，请允许弹窗后重试");
                } catch (e: any) {
                  toast("error", "打开会话失败：" + (e && e.message ? e.message : String(e)));
                }
              },
            }, "打开会话"),
            ...(isBlocking ? [
              R.createElement("button", {
                type: "button", className: "qm-set-mini", key: "rel",
                "data-qm-stale-release": r.tool_call_id,
                disabled: !!(st && st.busy),
                title: isExceeded ? "释放该问卷（唤醒对应会话）"
                  : "仍在观察期内，点击需二次确认",
                onClick: () => {
                  if (isExceeded) void staleRelease([r.tool_call_id]);
                  else askConfirm();
                },
              }, isExceeded ? "释放" : "强制释放"),
              R.createElement("button", {
                type: "button", className: "qm-set-mini", key: "term",
                "data-qm-stale-terminate": r.tool_call_id,
                // 置灰而不是隐藏：让用户知道这个动作存在、以及为什么此刻不能用。
                disabled: !!(st && st.busy) || !canTerm,
                title: canTerm
                  ? "终止该会话并取消其前台工具调用"
                  : "该问卷已无活跃等待，对应会话通常也已不存在，无需终止",
                onClick: () => { void staleTerminate([r.tool_call_id]); },
              }, "终止会话"),
            ] : [
              R.createElement("button", {
                type: "button", className: "qm-set-mini", key: "clean",
                "data-qm-stale-cleanup": r.tool_call_id,
                disabled: !!(st && st.busy),
                title: "清理该残留记录（仅收尾状态，无副作用）",
                onClick: () => { void staleRelease([r.tool_call_id], "清理"); },
              }, "清理残留"),
            ]),
          ]),
        ]);
      };

      // 分区渲染：标题 + 卡片列表 + 该区独立分页。空区不渲染（而不是隐藏），
      // 让「该类当前为 0」与「没扫到」永远可区分。
      const renderSection = (kind: string, title: string, hint: string,
                             list: any[], pageKey: "page" | "resPage") => {
        if (!list || !list.length) return null;
        const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
        const curPage = Math.min(
          Math.max(0, Number((st as any)[pageKey]) || 0), totalPages - 1);
        const pageRows = list.slice(curPage * PAGE_SIZE,
          curPage * PAGE_SIZE + PAGE_SIZE);
        const kids: any[] = [
          R.createElement("div", {
            className: "qm-set-stalesect", key: "sec",
            "data-qm-stale-section": kind,
          }, [
            R.createElement("span", {
              className: "qm-set-stalesecttitle", key: "t",
              "data-qm-stale-secttitle": kind,
            }, title),
            R.createElement("span", {
              className: "qm-set-stalesecthint", key: "h",
            }, hint),
          ]),
          R.createElement("div", {
            className: "qm-set-stalecards", key: "cards",
            "data-qm-stale-cards": kind,
          }, pageRows.map((r: any) => renderCard(r, kind))),
        ];
        // 单页时刻意不显示分页条：一个只有「1 / 1」且两个按钮都禁用的
        // 控件条只是噪音，用户会去点它并疑惑为什么没反应。
        if (totalPages > 1) {
          const go = (p: number) => {
            (settingsState.stale as any)[pageKey] = p;
            settingsRenderPanel();
          };
          const btn = (label: string, target: number, dis: boolean, k: string) =>
            R.createElement("button", {
              type: "button", className: "qm-set-mini", key: k,
              "data-qm-stale-page": String(target),
              disabled: dis,
              onClick: () => { go(target); },
            }, label);
          kids.push(R.createElement("div", {
            className: "qm-set-stalepager", key: "pg",
            "data-qm-stale-pager": kind,
          }, [
            btn("上一页", curPage - 1, curPage <= 0, "prev"),
            R.createElement("span", {
              className: "qm-set-stalepageinfo", key: "info",
              "data-qm-stale-pageinfo": String(curPage + 1),
            }, `第 ${curPage + 1} / ${totalPages} 页`
              + `（共 ${list.length} 条，每页 ${PAGE_SIZE} 条）`),
            btn("下一页", curPage + 1, curPage >= totalPages - 1, "next"),
          ]));
        }
        return kids;
      };

      const secBlocking = renderSection("blocking",
        `正在阻塞会话（${blocking.length} 条）`,
        "agent 正在等待这些问卷的作答结果；「释放」会唤醒对应会话继续运行。",
        blocking, "page");
      const secResidual = renderSection("residual",
        `异常残留（${residual.length} 条）`,
        "对应会话已不在等待（历史孤儿 / 已结束未收尾）；「清理残留」仅收尾状态，无副作用。",
        residual, "resPage");
      if (secBlocking) bodyKids.push(...secBlocking);
      if (secResidual) bodyKids.push(...secResidual);
    }
  }

  return R.createElement("div", { className: "qm-set-tabbody", key: "tb" }, bodyKids);
}

/** The centered modal (NOT a drawer). Renders nothing while closed. */
function SettingsPanel(props: {
  R: any; open: boolean; onClose: () => void;
  tab?: string; onTabChange?: (t: string) => void;
  scope?: string;
  /** 右上角「当前运行」胶囊：显示值 + 点击切换回调（2026-11-13 恢复可切换）。 */
  scopeChoice?: string;
  sessData?: any;
  cfg?: EffectiveConfig | null; cfgError?: string; chatId?: string;
  dirtyCount?: number; saving?: boolean; saveMsg?: string; conflictNote?: string;
  /** 挂起清理页签的状态（2026-11-15）。
   *
   *  ★ 必须显式透传：本面板是「模块级状态 + ReactDOM.render 整树重绘」的
   *    无 hooks 写法，组件只认 props。只在 settingsState 上加字段而忘了
   *    在这里传，分支里读到的永远是 undefined → 点扫描后界面一动不动，
   *    用户完全无法区分「扫描完没有数据」和「功能坏了」。
   */
  stale?: {
    rows: any[]; scanned: boolean; busy: boolean; msg: string; msgKind: string;
    /** 当前页码（0 起）。必须随 props 一起透传，否则翻页点了没反应 ——
     *  与 2026-11-15 那次「漏传 stale 导致页签永远空白」同一类缺陷。 */
    page: number;
    /** 分组与生效阈值（P1-b，2026-11-15）。同样必须透传：
     *  `threshold === null` = 未取到（渲染"加载中…"），**不是** 0（关闭）。 */
    exceeded: any[];
    within: any[];
    threshold: number | null;
    thrBusy: boolean;
    /** 性质二分（2026-11-18）：后端切好的两组 + 残留区页码 + 复制反馈。
     *  同样必须透传，否则两分区永远空白。 */
    blocking: any[];
    residual: any[];
    resPage: number;
    copied: string;
  };
}): any {
  const { R, open, onClose } = props;
  if (!open) return null;
  const antd = antdLib();
  const Modal = antd && antd.Modal;
  // ★ `tab === ""` 表示「配置未到达，页签未定」：此时**不高亮任何页签**，
  //   内容区渲染加载骨架（用户 2026-11-13 裁定方案A）。
  //   绝不能回落成 "session"/"default" —— 那正是"先画错页签再跳"的来源。
  const tabPending = !props.tab;
  const active = props.tab || "";
  // Scope follows the tab — there is no switcher any more, so nothing to lock.
  // 未定时按 global：骨架态不渲染任何可编辑控件，这个值不会被用户看到。
  const scope = TAB_IS_SESSION(active) ? "session" : "global";

  // ── 页签条（自绘，不依赖宿主 Tabs 组件名）──
  const tabBar = R.createElement("div", { className: "qm-set-tabs", key: "tabs" },
    SETTINGS_TABS.map((t) => R.createElement("button", {
      key: t.key, type: "button",
      className: "qm-set-tab"
        + (!tabPending && t.key === active ? " qm-set-tabon" : ""),
      onClick: () => { try { props.onTabChange && props.onTabChange(t.key); } catch (_) {} },
    }, t.label)));

  const activeMeta = SETTINGS_TABS.filter((t) => t.key === active)[0] || SETTINGS_TABS[0];
  // 右上角 = 参考稿头部的状态胶囊（status-pill），只保留「一个」元素：
  // 2026-11-12 用户反馈「运行模式出现了 2 个」→ 删掉并排的手动作用域选择器；
  // 2026-11-13 用户反馈「无法切换，之前是可以切换的」→ 让这个胶囊本身可点击，
  // 点击在「会话模式 / 默认模式」之间切换，并跳到对应页签（q0 裁定：
  // 保存目标与底部提示按页签走，与之前选择器一致）。
  // ── 右上角胶囊：只读状态指示（2026-11-13 用户第二轮裁定）────────────
  //
  // 三条裁定：
  //   ① q0：胶囊**只显示、不可点** —— 去掉 ⇄、去掉 hover/手型，
  //      切换作用域完全靠下方页签。
  //   ② q1+追加确认：胶囊文字**只显示「会话模式」/「默认模式」**，
  //      不带「当前运行：」前缀（用户第二次明确选了去前缀）。
  //   ③ q2：初始页签由本会话真实状态决定（有覆盖→会话，无→默认），
  //      在该页签点保存就写入该层。
  //
  // 为什么唯一依据是 has_session：曾经用 scopeChoice（= 点开了哪个页签）
  // 来显示，而它是跨会话共享的全局 localStorage 键 —— 在会话2 点「默认模式」
  // 就会让会话1 也显示默认模式（数据没错，标签骗人）。
  // 现在胶囊只回答一个问题：**这个会话实际按哪套配置在跑**。
  // ── 右上角状态胶囊（2026-11-23 架构重构后重定义）─────────────────
  //
  //  原实现显示旧的「当前模式」胶囊（会话模式/默认模式）——那是**会话层时代的产物**。
  // 会话层已整体下线（boss 裁定「全部采用统一的配置」），此时再显示
  // 「默认模式」会让用户以为还存在"默认 vs 会话"两套配置在切换，
  // 而实际只有一套。属于**旧文案暗示已不存在的功能**，必须改掉。
  //
  // 新语义：胶囊只回答「此刻按哪条时间策略在跑」——
  //   命中策略 → 显示策略名（如「夜间值守」）
  //   未命中   → 显示「默认参数」
  // 这与页面顶部的「此刻生效」横条同源（都用后端算好的 __schedule__），
  // 不自己再匹配一遍时段。
  const activeSched = (props.cfg && (props.cfg as any).schedule) || null;
  const schedLabel = activeSched && activeSched.name
    ? String(activeSched.name) : "默认参数";
  const runtimeScope = activeSched ? "schedule" : "default";
  const runtimeWrap = R.createElement("div", {
    className: "qm-set-runtime-wrap", key: "rtw",
    "data-qm-runtime-wrap": "1",
    title: activeSched
      ? ("当前命中时间策略：" + schedLabel)
      : "当前未命中任何时间策略，使用默认参数",
  }, [
    R.createElement("span", {
      className: "qm-set-runtime-label", key: "rtl",
    }, "当前生效："),
    // 纯展示元素（div 而非 button）：不可点、无 onClick、无 hover。
    // 用 div 而不是 disabled button，避免被当成"禁用控件"而显得可点。
    R.createElement("div", {
      className: "qm-set-runtime", key: "rt",
      "data-qm-runtime": runtimeScope,
      "data-qm-scope-badge": runtimeScope,
    }, schedLabel),
  ]);
  // ── 右上角关闭按钮（boss 2026-11-15 需求 2）──────────────────────
  // 头部行内独立按钮，点击走 onClose，未保存修改的确认逻辑保持不变。
  const closeBtn = R.createElement("button", {
    key: "close", type: "button",
    className: "qm-set-close", "data-qm-close": "1",
    title: "关闭", "aria-label": "关闭设置",
    onClick: () => { try { onClose(); } catch (_) {} },
  }, "✕");
  const head = R.createElement("div", { className: "qm-set-head", key: "h" }, [
    R.createElement("div", { className: "qm-set-title", key: "t" }, "问卷设置"),
    // ── 右侧组（boss 2026-11-15 二轮裁定）────────────────────────
    // 模式胶囊与关闭按钮「左右排列、中间不留间隔」：包进同一个无 gap 的
    // right 组，整组靠右与标题形成两端布局。
    R.createElement("div", { className: "qm-set-right", key: "rgt" }, [
      runtimeWrap,
      closeBtn,
    ]),
  ]);

  const hint = activeMeta.hint
    ? R.createElement("div", { className: "qm-set-subhint", key: "sh" }, activeMeta.hint)
    : null;

  // ── 作用域说明（静态一行，不再是切换器）──
  // The scope is decided by which tab you are on, so there is nothing to
  // toggle.  A single sentence still helps: it says ZERO of what the old
  // switcher said and cannot be mistaken for a control.
  // Banner text is per-tab: only the two scope tabs are about scope. Saying
  // "对所有会话生效的默认值" above a read-only diagnostics list was simply wrong.
  // 2026-11-04 用户裁定：三页的作用域说明文字全部去掉（多余），
  // 页签名与底部保存按钮文案已足够表达语义。
  const noteText = "";
  const sessionNote = noteText
    ? R.createElement("div", {
        className: active === "session" ? "qm-set-scopenote" : "qm-set-scopeglobalnote",
        key: "gn",
      }, noteText)
    : null;

  // ★ 未定态 → 加载骨架（用户 2026-11-13 裁定 q1：不显示"半成品"设置行）。
  //
  // 为什么必须挡住：`settingsTabBody` 会按 schema 默认值画出完整的设置行，
  // 数据到达后再整块换成真实值 —— 用户看到的就是"行先以默认值出现、
  // 再跳成真实值"，与页签闪烁是同一类观感问题，只是发生在内容区。
  // 骨架只占位、不承载任何可操作控件，不会误导也不会被误点。
  const skeleton = tabPending
    ? R.createElement("div", {
        className: "qm-set-skeleton", "data-qm-skeleton": "1",
        key: "skel", style: { padding: "8px 24px 20px" },
      }, [0, 1, 2].map((i) => R.createElement("div", {
        key: "sk" + i,
        style: {
          height: 44, marginBottom: 10, borderRadius: 8,
          background: "var(--app-fill-subtle, rgba(127,127,127,0.10))",
          animation: "qm-set-pulse 1.2s ease-in-out infinite",
          animationDelay: (i * 0.15) + "s",
        },
      })))
    : null;

  const tabBody = tabPending
    ? skeleton
    : settingsTabBody(R, active, scope, props.sessData, {
        modelOptions: props.modelOptions,
        templateOptions: props.templateOptions,
        providerGroups: props.providerGroups,
      });

  // ── 底部保存条（2026-11-12 用户裁定重排）──
  // One save button for the whole modal (the agreed model): it persists the
  // accumulated draft to whichever scope is currently selected.
  // 布局：左侧 = 未保存提示 + 保存目标说明；右下角 = 取消 + 保存（高亮）。
  // 「还原」按钮移除（易误点）；「取消」= 丢弃本次未保存的修改（不关闭面板）。
  const dirty = props.dirtyCount || 0;
  // ── 保存目标说明（2026-11-23 架构重构后重写）──────────────────────
  //
  //  原文案建立在**已下线的会话层模型**上：
  //   · 「保存到本会话（只覆盖你改过的项，不改全局）」
  //   · 「保存为全局默认（对未设会话的会话生效）」
  //   · 「时段调度为界面预览（本版不保存）」← 这句最误导：时间策略
  //      现在**是真的落盘生效**，还说"不保存"等于向用户提供错误信息。
  //
  // 重构后只有一套配置，保存目标按**页签性质**说事实即可：
  //   · 时间策略 / 问卷参数组 / 通知配置 → 保存的是库条目，不是 prefs
  //   · 默认参数 / 行为参数 → 保存到全局基础配置
  //   · 提示词 → 保存模板库
  //
  // 判据用「实际会写到哪」而不是「用户在哪个页签」，避免文案与行为脱节。
  const activeTabForFoot = String(props.tab || "");
  const subForFoot = String(settingsState.runSub || "default");
  let targetLabel: string;
  if (activeTabForFoot === "schedule") {
    targetLabel = "时间策略与参数库是即时保存的（每次「完成」立即生效，无需点这里）";
  } else if (activeTabForFoot === "run" && subForFoot === "param-sets") {
    targetLabel = "问卷参数组即时保存；此按钮用于保存下方的全局基础配置改动";
  } else if (activeTabForFoot === "run" && subForFoot === "notify-profiles") {
    targetLabel = "通知配置即时保存；通知渠道改动需点此保存";
  } else if (activeTabForFoot === "run" && subForFoot === "prompt") {
    targetLabel = "保存提示词模板（模板库对全部会话共享，不改运行模式）";
  } else if (activeTabForFoot === "run" && subForFoot === "custom-api") {
    targetLabel = "自定义 API 配置属于全局基础配置，改动据此按钮保存后生效";
  } else if (activeTabForFoot === "run" && subForFoot === "behavior") {
    targetLabel = "这些行为参数属于全局基础配置，对全部会话统一生效";
  } else if (activeTabForFoot === "run") {
    targetLabel = "保存到全局基础配置（所有会话共用同一份，改动立即对全部会话生效）";
  } else {
    // 兜底：未知页签也要给一句真实的说明，不能让用户看到错的话
    targetLabel = "保存当前页签的改动";
  }
  const foot = R.createElement("div", { className: "qm-set-foot", key: "foot" }, [
    R.createElement("div", { className: "qm-set-footleft", key: "fl" }, [
      dirty
        ? R.createElement("span", { className: "qm-set-dirty", key: "d" }, [
            R.createElement("span", { className: "qm-set-dirtydot", key: "dot" }),
            "有 " + dirty + " 项未保存",
          ])
        : null,
      R.createElement("span", { className: "qm-set-scopetarget", key: "t" }, targetLabel),
    ]),
    R.createElement("div", { className: "qm-set-footbtns", key: "fb" }, [
      // ── 撤销按钮（boss 2026-11-15 需求 3，第二轮重做）──────────────
      // 取代原「取消」按钮。只要有未保存的修改（dirty>0）就出现，
      // 不需要先保存过。点击 = 放弃本次全部未保存修改，界面立即恢复为
      // 上一次保存的参数（清空 draft 后 cfgValue 直接回落到已保存值），
      // 纯前端恢复、不发任何保存请求；要落库必须再手动点「保存」。
      (dirty > 0)
        ? R.createElement("button", {
            key: "undo", type: "button",
            className: "qm-set-btn", "data-qm-undo": "1",
            disabled: !!props.saving,
            title: "放弃未保存的修改，恢复到上一次保存的参数",
            onClick: () => { cfgDiscard(); settingsRenderPanel(); },
          }, "撤销")
        : null,
      // 保存按钮在「时间策略」页隐藏（2026-11-23）：
      // 该页所有写操作都是即时的（策略/参数组/通知配置各自走 CRUD 端点），
      // 展示一个"保存"按钮却什么也不保存，属**假控件** —— 用户点了没反应
      // 会以为坏了。只在可能有 prefs 草稿的页签显示。
      (activeTabForFoot === "schedule")
        ? null
        : R.createElement("button", {
            key: "save", type: "button",
            className: "qm-set-btn qm-set-btnprimary", "data-qm-save": "1",
            // 保存始终可点（用户裁定 2026-11-12）：即使无未保存修改，也允许
            // 把当前值固化到目标作用域；只有请求进行中才禁用。
            disabled: !!props.saving,
            onClick: () => { void cfgSave(); },
          }, props.saving ? "保存中…" : "保存"),
    ]),
  ]);

  const saveMsgLine = props.saveMsg
    ? R.createElement("div", { className: "qm-set-saveMsg", key: "sm" }, props.saveMsg)
    : null;

  // 并发覆盖提示（data-qm-conflict 供测试断言）。放在成功提示之后，
  // 同一次保存可能两者都有：保存成功 + 覆盖了别处的改动。
  const conflictLine = props.conflictNote
    ? R.createElement("div", {
        className: "qm-set-conflict", key: "cf", "data-qm-conflict": "1",
      }, props.conflictNote)
    : null;

  // 参考稿布局：头部/页签/底部固定，仅中间内容区滚动（footer 永不被裁掉）。
  const scroll = R.createElement("div", { className: "qm-set-scroll", key: "scroll" }, [
    sessionNote, hint, tabBody, saveMsgLine, conflictLine,
  ]);
  // 需求 1（2026-11-24）：删除二次确认气泡。挂在面板根内居中（qm-set-wrap
  // 已设 position:relative）；删除不可逆，必须显式点「确定删除」才执行。
  const dc = settingsState.delConfirm;
  const delConfirmNode = dc
    ? R.createElement("div", {
        key: "delconfirm", className: "qm-set-delconfirm",
        "data-qm-delconfirm": "1", role: "dialog", "aria-label": "确认删除",
      }, [
        R.createElement("div", { key: "t", className: "qm-set-dctitle" },
          "确定删除「" + (dc.name || "该条目") + "」？"),
        R.createElement("div", { key: "d", className: "qm-set-dcdesc" },
          "删除后不可恢复。"),
        R.createElement("div", { key: "b", className: "qm-set-dcbtns" }, [
          R.createElement("button", {
            key: "c", type: "button", className: "qm-set-btn",
            "data-qm-delconfirm-cancel": "1",
            onClick: () => { settingsState.delConfirm = null; settingsRenderPanel(); },
          }, "取消"),
          R.createElement("button", {
            key: "ok", type: "button", className: "qm-set-btn qm-set-dcok",
            "data-qm-delconfirm-ok": "1",
            onClick: () => { void executeConfirmedDelete(); },
          }, "确定删除"),
        ]),
      ])
    : null;
  const body = R.createElement("div", { className: "qm-set-wrap" }, [
    head, tabBar, scroll, foot, delConfirmNode,
  ]);

  if (!Modal) {
    // Fallback when the host injects no antd.Modal.  It MUST provide its own
    // close affordances — the Modal path gets them from onCancel, and a
    // self-drawn panel with no close button traps the user with no way out.
    return R.createElement("div", {
      className: "qm-set-wrap qm-set-fallback",
      "data-qm-fallback": "1",
      style: {
        position: "fixed", left: "50%", top: "8%", transform: "translateX(-50%)",
        width: "min(680px, 92vw)", maxWidth: "92vw",
        zIndex: 1200, padding: 16, borderRadius: 12,
        background: "var(--app-bg-elevated,#fff)",
        border: "1px solid var(--app-border-subtle,rgba(127,127,127,0.35))",
        boxShadow: "0 8px 28px rgba(0,0,0,0.18)",
      },
    }, [
      // Close button, wired to the SAME handler as Modal's onCancel so the
      // unsaved-edit confirmation still applies.
      R.createElement("button", {
        key: "close", type: "button",
        className: "qm-set-fallbackclose", "data-qm-fallback-close": "1",
        title: "关闭", "aria-label": "关闭设置",
        onClick: () => { try { onClose(); } catch (_) {} },
      }, "✕"),
      body,
    ]);
  }
  return R.createElement(Modal, {
    open: true, centered: true, footer: null, title: null,
    // 关闭入口在头部行内（.qm-set-close，见 head）。这里必须保持 null：
    // antd 默认 closeIcon 绝对定位在弹窗角落，会与「当前模式」胶囊挤在一起
    //（boss 2026-11-15 反馈的位置问题），且会与头部按钮形成双 ✕。
    closeIcon: null,
    onCancel: onClose, destroyOnClose: true,
    // 小屏适配（2026-11-13 用户反馈）：固定 680 在窄屏会贴边/溢出。
    // min() 让宽度随视口收缩，92vw 两侧各留 4% 呼吸位。
    width: "min(680px, 92vw)", zIndex: 1200, style: { maxWidth: "92vw" },
    wrapClassName: "qm-set-modal",
  }, body);
}

function registerSettingsEntry(chat: any): void {
  try {
    const sender = chat && chat.sender;
    const R = host().React;
    if (!R) return;
    if (!sender || typeof sender.addPrefix !== "function") {
      console.log("[question-modal] chat.sender.addPrefix unavailable — settings entry skipped");
      return;
    }
    // Hand the host a REACT ELEMENT (prompt-forge's proven pattern), so the
    // host's own renderer owns the button. We never touch that node.
    const node = R.createElement(SettingsButton, {
      R,
      onOpen: () => { openSettingsPanel(); },
    });
    sender.addPrefix(PLUGIN_ID, node, {
      id: "question-modal.settings-btn", order: SETTINGS_ORDER,
    });
    console.log("[question-modal] settings entry registered (order " + SETTINGS_ORDER + ")");
  } catch (e) {
    console.error("[question-modal] settings entry failed:", e);
  }
}

// ══════════════════════════════════════════════════════════════════
// Register through the native tool-render channel
// ══════════════════════════════════════════════════════════════════
function register(): boolean {
  const chat = chatApi();
  if (!chat || typeof chat.toolRender !== "function") return false;
  try {
    injectStyles();
    chat.toolRender(PLUGIN_ID, TOOL_NAME, AskUserCard);
    console.log("[question-modal] registered via chat.toolRender for", TOOL_NAME);
    registerSettingsEntry(chat);
    return true;
  } catch (e) {
    console.error("[question-modal] toolRender failed:", e);
    return false;
  }
}

(function boot(attempt: number) {
  if (register()) return;
  if (attempt > 40) { console.warn("[question-modal] chat.toolRender never available"); return; }
  setTimeout(() => boot(attempt + 1), 500);
})(0);

console.log("[question-modal] frontend loaded (v1.3.4 — answered-card release escape + no false success)");
