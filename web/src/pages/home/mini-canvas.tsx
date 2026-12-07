import { useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, Check, ChevronDown, ChevronRight, Maximize2, MessageSquare, RotateCcw, ShoppingBag, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

const STAGE = { w: 700, h: 470 };
const STEP = 8;

type StageTab = "canvas" | "studio" | "agent";
type StudioSubMode = "product" | "freeform";
type NodeId = "prompt" | "config" | "image";
type Box = { x: number; y: number; w: number; h: number };

const BASE: Record<NodeId, Box> = {
    prompt: { x: 22, y: 54, w: 202, h: 132 },
    config: { x: 292, y: 172, w: 176, h: 182 },
    image: { x: 520, y: 62, w: 158, h: 198 },
};

const IDS: NodeId[] = ["prompt", "config", "image"];

type RecipeItem = {
    id: string;
    nameKey: string;
    cover: string;
    swatches: [string, string, string];
    riser: boolean;
};

/* 与图像工作台最新精简后的 4 套内置视觉配方一一对应 */
const RECIPES: RecipeItem[] = [
    { id: "sunlight-window", nameKey: "sunlight", cover: "style-covers/sunlight-window.webp", swatches: ["#FAF5EC", "#EADFCB", "#B09B72"], riser: false },
    { id: "desk-minimal", nameKey: "desk", cover: "style-covers/desk-minimal.webp", swatches: ["#F3EDE4", "#E0D2BE", "#A8845A"], riser: false },
    { id: "morandi-still", nameKey: "morandi", cover: "style-covers/morandi-still.webp", swatches: ["#F2E7E4", "#DCC7C1", "#A8837C"], riser: true },
    { id: "acrylic-float", nameKey: "acrylic", cover: "style-covers/acrylic-float.webp", swatches: ["#F2F5F7", "#DDE4EA", "#9AA7B2"], riser: true },
];

const TAB_ROUTES: Record<StageTab, string> = {
    canvas: "/canvas",
    studio: "/image",
    agent: "/agent",
};

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function path(fromX: number, fromY: number, toX: number, toY: number) {
    const curve = Math.max(Math.abs(toX - fromX) * 0.5, 50);
    return `M ${fromX} ${fromY} C ${fromX + curve} ${fromY}, ${toX - curve} ${toY}, ${toX} ${toY}`;
}

function boxStyle(box: Box) {
    return {
        "--nx": `${(box.x / STAGE.w) * 100}%`,
        "--ny": `${(box.y / STAGE.h) * 100}%`,
        "--nw": `${(box.w / STAGE.w) * 100}%`,
        "--nh": `${(box.h / STAGE.h) * 100}%`,
    } as CSSProperties;
}

export function MiniCanvas() {
    const { t } = useTranslation();
    const baseUrl = import.meta.env.BASE_URL;

    /* 舞台页签：无限画布 / 图像工作台 / 对话工作台 */
    const [activeTab, setActiveTab] = useState<StageTab>("canvas");

    /* 无限画布状态 */
    const [boxes, setBoxes] = useState(BASE);
    const [running, setRunning] = useState(false);
    const stageRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{ id: NodeId; box: Box; x: number; y: number; scale: number } | null>(null);

    /* 图像工作台状态 */
    const [studioMode, setStudioMode] = useState<StudioSubMode>("product");
    const [recipeId, setRecipeId] = useState<string>(RECIPES[0].id);
    const [transparentBg, setTransparentBg] = useState(false);

    /* 对话工作台状态：step 0=思考中, 1=首张落库, 2=全部完成 */
    const [agentStep, setAgentStep] = useState<0 | 1 | 2>(2);
    const [thoughtOpen, setThoughtOpen] = useState(true);
    const agentTimersRef = useRef<number[]>([]);

    useEffect(() => {
        if (!running) return;
        const timer = window.setTimeout(() => setRunning(false), 1600);
        return () => window.clearTimeout(timer);
    }, [running]);

    const clearAgentTimers = () => {
        agentTimersRef.current.forEach((id) => window.clearTimeout(id));
        agentTimersRef.current = [];
    };

    const replayAgent = () => {
        clearAgentTimers();
        setAgentStep(0);
        const t1 = window.setTimeout(() => setAgentStep(1), 850);
        const t2 = window.setTimeout(() => setAgentStep(2), 1800);
        agentTimersRef.current = [t1, t2];
    };

    useEffect(() => clearAgentTimers, []);

    const start = (id: NodeId) => (event: ReactPointerEvent<HTMLDivElement>) => {
        const stage = stageRef.current;
        if (event.pointerType !== "mouse" || !stage) return;
        drag.current = { id, box: boxes[id], x: event.clientX, y: event.clientY, scale: stage.clientWidth / STAGE.w };
        event.currentTarget.setPointerCapture(event.pointerId);
    };

    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const current = drag.current;
        if (!current) return;
        const { box } = current;
        setBoxes((previous) => ({
            ...previous,
            [current.id]: {
                ...box,
                x: clamp(box.x + (event.clientX - current.x) / current.scale, 0, STAGE.w - box.w),
                y: clamp(box.y + (event.clientY - current.y) / current.scale, 0, STAGE.h - box.h),
            },
        }));
    };

    const stop = () => {
        drag.current = null;
    };

    /* 拖拽只有鼠标能完成，键盘用方向键补上同样的能力，聚焦时一次挪 8px */
    const nudge = (id: NodeId) => (event: ReactKeyboardEvent<HTMLDivElement>) => {
        const delta = {
            ArrowLeft: [-STEP, 0],
            ArrowRight: [STEP, 0],
            ArrowUp: [0, -STEP],
            ArrowDown: [0, STEP],
        } as const;
        const key = event.key as keyof typeof delta;
        if (!(key in delta)) return;
        event.preventDefault();
        const [dx, dy] = delta[key];
        setBoxes((previous) => {
            const box = previous[id];
            return {
                ...previous,
                [id]: {
                    ...box,
                    x: clamp(box.x + dx, 0, STAGE.w - box.w),
                    y: clamp(box.y + dy, 0, STAGE.h - box.h),
                },
            };
        });
    };

    const { prompt, config, image } = boxes;
    const links = [
        path(prompt.x + prompt.w, prompt.y + prompt.h / 2, config.x, config.y + config.h / 2),
        path(config.x + config.w, config.y + config.h / 2, image.x, image.y + image.h / 2),
    ];

    const node = (id: NodeId) => ({
        tabIndex: 0,
        "aria-label": t(`home.demo.${id}Label`),
        onPointerDown: start(id),
        onPointerMove: move,
        onPointerUp: stop,
        onPointerCancel: stop,
        onKeyDown: nudge(id),
    });

    const activeRecipe = RECIPES.find((item) => item.id === recipeId) ?? RECIPES[0];

    const stageTabs: { id: StageTab; label: string; icon: typeof Maximize2 }[] = [
        { id: "canvas", label: t("home.demo.tabs.canvas"), icon: Maximize2 },
        { id: "studio", label: t("home.demo.tabs.studio"), icon: ShoppingBag },
        { id: "agent", label: t("home.demo.tabs.agent"), icon: MessageSquare },
    ];

    const metaText =
        activeTab === "canvas"
            ? `${t("home.demo.nodeCount")} · ${t("home.demo.zoom")}`
            : activeTab === "studio"
              ? studioMode === "product"
                  ? t("home.demo.studio.metaProduct")
                  : t("home.demo.studio.metaFreeform")
              : t("home.demo.agent.meta");

    const captionText =
        activeTab === "canvas"
            ? t("home.demo.hint")
            : activeTab === "studio"
              ? t("home.demo.studio.hint")
              : t("home.demo.agent.hint");

    return (
        <figure className="demo">
            <div className="demo-workspace">
                <div className="demo-bar">
                    <div className="demo-tabs" role="tablist" aria-label={t("home.demo.tabs.label")}>
                        {stageTabs.map((item) => {
                            const Icon = item.icon;
                            const selected = item.id === activeTab;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={selected}
                                    className={`demo-tab${selected ? " is-active" : ""}`}
                                    onClick={() => setActiveTab(item.id)}
                                >
                                    <Icon aria-hidden="true" />
                                    <span>{item.label}</span>
                                </button>
                            );
                        })}
                    </div>
                    <div className="demo-bar-right">
                        <span className="demo-bar-meta">{metaText}</span>
                        <Link to={TAB_ROUTES[activeTab]} className="demo-bar-open" title={t("home.demo.openWorkspace")} aria-label={t("home.demo.openWorkspace")}>
                            <ArrowUpRight aria-hidden="true" />
                        </Link>
                    </div>
                </div>

                {activeTab === "canvas" ? (
                    <div className="demo-stage demo-stage-canvas" ref={stageRef}>
                        <svg className="demo-links" viewBox={`0 0 ${STAGE.w} ${STAGE.h}`} aria-hidden="true">
                            {links.map((d) => (
                                <path key={d} className={`demo-link${running ? " is-flowing" : ""}`} d={d} />
                            ))}
                        </svg>

                        <div className="demo-node" style={boxStyle(prompt)} {...node("prompt")}>
                            <span className="demo-node-head">{t("home.demo.textLabel")}</span>
                            <p className="demo-text">{t("home.demo.textBody")}</p>
                        </div>

                        <div className="demo-node" style={boxStyle(config)} {...node("config")}>
                            <span className="demo-node-head">{t("home.demo.configLabel")}</span>
                            <div className="demo-rows">
                                <div>
                                    <span>{t("home.demo.ratio")}</span>
                                    <span>{t("home.demo.ratioValue")}</span>
                                </div>
                                <div>
                                    <span>{t("home.demo.resolution")}</span>
                                    <span>{t("home.demo.resolutionValue")}</span>
                                </div>
                                <div>
                                    <span>{t("home.demo.model")}</span>
                                    <span>{t("home.demo.modelValue")}</span>
                                </div>
                            </div>
                            <button type="button" className="demo-generate" disabled={running} onPointerDown={(event) => event.stopPropagation()} onClick={() => setRunning(true)}>
                                {running ? t("home.demo.generating") : t("home.demo.generate")}
                            </button>
                        </div>

                        <div className="demo-node demo-node-image" style={boxStyle(image)} {...node("image")}>
                            <span className="demo-node-head">{t("home.demo.imageLabel")}</span>
                            <img className="demo-image" src={`${baseUrl}home/glass-facade.jpg`} width={960} height={640} alt={t("home.demo.imageAlt")} />
                        </div>

                        <div className="demo-minimap" aria-hidden="true">
                            {IDS.map((id) => (
                                <span key={id} style={boxStyle(boxes[id])} />
                            ))}
                        </div>
                    </div>
                ) : null}

                {activeTab === "studio" ? (
                    <div className="demo-stage demo-stage-studio">
                        <div className="studio-demo-ctrl">
                            <div className="studio-demo-switch" role="group" aria-label={t("home.demo.studio.modeLabel")}>
                                <button
                                    type="button"
                                    className={`studio-demo-mode${studioMode === "product" ? " is-active" : ""}`}
                                    aria-pressed={studioMode === "product"}
                                    onClick={() => setStudioMode("product")}
                                >
                                    {t("home.demo.studio.product")}
                                </button>
                                <button
                                    type="button"
                                    className={`studio-demo-mode${studioMode === "freeform" ? " is-active" : ""}`}
                                    aria-pressed={studioMode === "freeform"}
                                    onClick={() => setStudioMode("freeform")}
                                >
                                    {t("home.demo.studio.freeform")}
                                </button>
                            </div>

                            {studioMode === "product" ? (
                                <>
                                    <div className="studio-demo-block">
                                        <div className="studio-demo-head">
                                            <span className="studio-demo-no">01</span>
                                            <span>{t("home.demo.studio.recipeTitle")}</span>
                                        </div>
                                        <div className="studio-demo-recipes">
                                            {RECIPES.map((recipe) => {
                                                const active = recipe.id === activeRecipe.id;
                                                return (
                                                    <button
                                                        key={recipe.id}
                                                        type="button"
                                                        className={`studio-demo-chip${active ? " is-active" : ""}`}
                                                        aria-pressed={active}
                                                        onClick={() => setRecipeId(recipe.id)}
                                                    >
                                                        {active ? <Check aria-hidden="true" /> : null}
                                                        <span>{t(`home.demo.studio.recipes.${recipe.nameKey}`)}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        <div className="studio-demo-palette">
                                            <span className="studio-demo-swatches" aria-hidden="true">
                                                {activeRecipe.swatches.map((hex) => (
                                                    <i key={hex} style={{ background: hex }} />
                                                ))}
                                            </span>
                                            <span>{activeRecipe.riser ? t("home.demo.studio.withRiser") : t("home.demo.studio.naturalSurface")}</span>
                                        </div>
                                    </div>

                                    <div className="studio-demo-block">
                                        <div className="studio-demo-head">
                                            <span className="studio-demo-no">02</span>
                                            <span>{t("home.demo.studio.outputTitle")}</span>
                                            <span className="studio-demo-meta-inline">{t("home.demo.studio.keepAngle")}</span>
                                        </div>
                                        <div className="studio-demo-grid">
                                            <div>
                                                <span>{t("home.demo.ratio")}</span>
                                                <strong>3:4</strong>
                                            </div>
                                            <div>
                                                <span>{t("home.demo.count")}</span>
                                                <strong>2</strong>
                                            </div>
                                            <div>
                                                <span>{t("home.demo.resolution")}</span>
                                                <strong>2K</strong>
                                            </div>
                                            <div className="studio-demo-grid-wide">
                                                <span>{t("home.demo.model")}</span>
                                                <strong>gpt-image-2</strong>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div className="studio-demo-block">
                                        <div className="studio-demo-head">
                                            <span className="studio-demo-no">01</span>
                                            <span>{t("home.demo.studio.refsTitle")}</span>
                                            <span className="studio-demo-meta-inline">2 / 4</span>
                                        </div>
                                        <div className="studio-demo-refs">
                                            <div className="studio-demo-ref">
                                                <img src={`${baseUrl}home/glass-facade.jpg`} alt="" />
                                                <i>1</i>
                                            </div>
                                            <div className="studio-demo-ref">
                                                <img src={`${baseUrl}style-covers/sunlight-window.webp`} alt="" />
                                                <i>2</i>
                                            </div>
                                            <div className="studio-demo-ref-add" aria-hidden="true">
                                                + {t("home.demo.studio.addRef")}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="studio-demo-block">
                                        <div className="studio-demo-head">
                                            <span className="studio-demo-no">02</span>
                                            <span>{t("home.demo.studio.promptTitle")}</span>
                                        </div>
                                        <div className="studio-demo-prompt">
                                            <p>
                                                <span className="studio-demo-mention">{t("home.demo.studio.mention1")}</span>
                                                {t("home.demo.studio.promptMid")}
                                                <span className="studio-demo-mention">{t("home.demo.studio.mention2")}</span>
                                                {t("home.demo.studio.promptEnd")}
                                            </p>
                                            <div className="studio-demo-prompt-bar">
                                                <span>{t("home.demo.studio.fromLibrary")}</span>
                                                <span>
                                                    <Sparkles aria-hidden="true" />
                                                    {t("home.demo.studio.optimize")}
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="studio-demo-block">
                                        <div className="studio-demo-head">
                                            <span className="studio-demo-no">03</span>
                                            <span>{t("home.demo.studio.outputTitle")}</span>
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-checked={transparentBg}
                                                className={`studio-demo-toggle${transparentBg ? " is-on" : ""}`}
                                                onClick={() => setTransparentBg((v) => !v)}
                                            >
                                                <span>{t("home.demo.studio.transparent")}</span>
                                                <i aria-hidden="true" />
                                            </button>
                                        </div>
                                        <div className="studio-demo-grid">
                                            <div>
                                                <span>{t("home.demo.ratio")}</span>
                                                <strong>16:9</strong>
                                            </div>
                                            <div>
                                                <span>{t("home.demo.resolution")}</span>
                                                <strong>2K</strong>
                                            </div>
                                            <div className="studio-demo-grid-wide">
                                                <span>{t("home.demo.model")}</span>
                                                <strong>gpt-image-2</strong>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="studio-demo-wall">
                            <div className="studio-demo-wall-head">
                                <span>{t("home.demo.studio.resultWall")}</span>
                                <span className="studio-demo-meta-inline">
                                    {studioMode === "product" ? "3:4 · 2048×2730" : transparentBg ? t("home.demo.studio.pngAlpha") : "16:9 · 2K"}
                                </span>
                            </div>
                            {studioMode === "product" ? (
                                <div className="studio-demo-single">
                                    <img
                                        key={activeRecipe.id}
                                        className="result-card-in"
                                        src={`${baseUrl}${activeRecipe.cover}`}
                                        alt={t(`home.demo.studio.recipes.${activeRecipe.nameKey}`)}
                                    />
                                    <div className="studio-demo-card-foot">
                                        <strong>{t(`home.demo.studio.recipes.${activeRecipe.nameKey}`)}</strong>
                                        <span>3:4 · 2048×2730</span>
                                    </div>
                                </div>
                            ) : (
                                <div className="studio-demo-pair">
                                    <div className={`studio-demo-card${transparentBg ? " is-transparent" : ""}`}>
                                        <img src={`${baseUrl}style-covers/acrylic-float.webp`} alt="" />
                                        <div className="studio-demo-card-foot">
                                            <strong>{t("home.demo.studio.freeformCard1")}</strong>
                                            <span>{transparentBg ? "PNG · α" : "16:9"}</span>
                                        </div>
                                    </div>
                                    <div className={`studio-demo-card${transparentBg ? " is-transparent" : ""}`}>
                                        <img src={`${baseUrl}home/glass-facade.jpg`} alt="" />
                                        <div className="studio-demo-card-foot">
                                            <strong>{t("home.demo.studio.freeformCard2")}</strong>
                                            <span>{transparentBg ? "PNG · α" : "16:9"}</span>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                ) : null}

                {activeTab === "agent" ? (
                    <div className="demo-stage demo-stage-agent">
                        <div className="agent-demo-chat">
                            <div className="agent-demo-msg agent-demo-user">
                                <img src={`${baseUrl}style-covers/morandi-still.webp`} alt="" className="agent-demo-attach" />
                                <p>{t("home.demo.agent.userMsg")}</p>
                            </div>

                            <div className="agent-demo-msg agent-demo-assistant">
                                <button type="button" className="agent-demo-thought-head" onClick={() => setThoughtOpen((v) => !v)} aria-expanded={thoughtOpen}>
                                    {thoughtOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                                    <span>{agentStep === 0 ? t("home.demo.agent.thinking") : t("home.demo.agent.thoughtLabel")}</span>
                                    {agentStep === 0 ? <span className="thinking-dots thinking-dots-muted" aria-hidden="true" /> : null}
                                </button>
                                {thoughtOpen ? <p className="agent-demo-thought-body">{t("home.demo.agent.thoughtBody")}</p> : null}

                                <div className="agent-demo-tools">
                                    <div className={`agent-demo-tool${agentStep >= 1 ? " is-done" : " is-running"}`}>
                                        <span className="agent-demo-tool-dot" aria-hidden="true" />
                                        <code>edit_image</code>
                                        <span>{t("home.demo.agent.tool1")}</span>
                                    </div>
                                    <div className={`agent-demo-tool${agentStep >= 2 ? " is-done" : agentStep === 1 ? " is-running" : ""}`}>
                                        <span className="agent-demo-tool-dot" aria-hidden="true" />
                                        <code>edit_image</code>
                                        <span>{t("home.demo.agent.tool2")}</span>
                                    </div>
                                </div>

                                {agentStep === 2 ? <p className="agent-demo-reply">{t("home.demo.agent.reply")}</p> : null}
                            </div>

                            <div className="agent-demo-foot">
                                <span className="agent-demo-models">{t("home.demo.agent.models")}</span>
                                <button type="button" className="agent-demo-replay" onClick={replayAgent} disabled={agentStep < 2}>
                                    <RotateCcw aria-hidden="true" />
                                    <span>{agentStep < 2 ? t("home.demo.agent.running") : t("home.demo.agent.replay")}</span>
                                </button>
                            </div>
                        </div>

                        <div className="agent-demo-results">
                            <div className="studio-demo-wall-head">
                                <span>{t("home.demo.agent.resultsTitle")}</span>
                                <span className="studio-demo-meta-inline">{t("home.demo.agent.resultCount", { count: agentStep })}</span>
                            </div>
                            <div className="agent-demo-grid">
                                {agentStep >= 1 ? (
                                    <div className="studio-demo-card result-card-in">
                                        <img src={`${baseUrl}style-covers/sunlight-window.webp`} alt="" />
                                        <div className="studio-demo-card-foot">
                                            <strong>{t("home.demo.studio.recipes.sunlight")}</strong>
                                            <span>3:4</span>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="agent-demo-skeleton">
                                        <div className="agent-demo-sweep result-pending-sweep" />
                                        <span>{t("home.demo.generating")}</span>
                                    </div>
                                )}

                                {agentStep >= 2 ? (
                                    <div className="studio-demo-card result-card-in">
                                        <img src={`${baseUrl}style-covers/desk-minimal.webp`} alt="" />
                                        <div className="studio-demo-card-foot">
                                            <strong>{t("home.demo.studio.recipes.desk")}</strong>
                                            <span>3:4</span>
                                        </div>
                                    </div>
                                ) : (
                                    <div className="agent-demo-skeleton">
                                        <div className="agent-demo-sweep result-pending-sweep" />
                                        <span>{agentStep === 1 ? t("home.demo.generating") : t("home.demo.agent.queued")}</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                ) : null}
            </div>
            <figcaption className="demo-caption">{captionText}</figcaption>
        </figure>
    );
}
