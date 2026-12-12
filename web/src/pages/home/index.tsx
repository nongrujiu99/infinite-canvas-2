import { Button } from "antd";
import { ArrowRight, FileText, Group, Image as ImageIcon, Maximize2, MessageSquare, Music2, Scissors, Settings2, ShoppingBag, Type, Video } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { useThemeStore } from "@/stores/use-theme-store";

import { MiniCanvas } from "./mini-canvas";
import "./home.css";

type Row = { name: string; text: string };
type Step = { title: string; text: string };
type Param = { name: string; items: string[] };
type StudioCard = {
    slug: "canvas" | "image" | "agent" | "prompts";
    name: string;
    badge: string;
    text: string;
    tags: string[];
    action: string;
};

const REPO_URL = "https://github.com/nongrujiu99/infinite-canvas-2";
const PHOTO_URL = "https://commons.wikimedia.org/wiki/File:Fragment_of_160_Front_Street_West,_Toronto.jpg";

/* 四套工作台图标与顶部导航保持同一套语义 */
const STUDIO_ICONS = {
    canvas: Maximize2,
    image: ShoppingBag,
    agent: MessageSquare,
    prompts: FileText,
} as const;

/* 与画布里的七种节点一一对应，图标沿用节点自身的语汇 */
const NODE_ICONS = [Type, ImageIcon, Video, Music2, Settings2, Group, Scissors];

export default function HomePage() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    /* 截图跟着主题走：浅色页面上摆一张深色画布，等于在页面里开个洞。
       两张图同一次取景、同一条链路，只是换了主题，按当前主题取其中一张 */
    const theme = useThemeStore((state) => state.theme);
    const baseUrl = import.meta.env.BASE_URL;
    /* 走 BASE_URL：站点部署在子路径（GitHub Pages 的 /repo/）时绝对路径会 404 */
    const shotSrc = `${baseUrl}home/${theme === "dark" ? "canvas.webp" : "canvas-light.webp"}`;

    const studios = t("home.studios.items", { returnObjects: true }) as unknown as StudioCard[];
    const steps = t("home.chain.steps", { returnObjects: true }) as unknown as Step[];
    const nodes = t("home.nodes.rows", { returnObjects: true }) as unknown as Row[];
    const params = t("home.params.rows", { returnObjects: true }) as unknown as Param[];
    const facts = t("home.local.facts", { returnObjects: true }) as unknown as string[];
    const heroNotes = t("home.hero.notes", { returnObjects: true }) as unknown as string[];

    /* 首屏底部的索引：把下面四节搬到入口，不重复正文 */
    const indexItems = [
        { no: "01", href: "#studios", title: t("home.index.studios") },
        { no: "02", href: "#canvas", title: t("home.index.canvas") },
        { no: "03", href: "#capabilities", title: t("home.index.capabilities") },
        { no: "04", href: "#local", title: t("home.index.local") },
    ];

    return (
        <main className="ic-home">
            <section className="hero">
                <div className="wrap stage-grid">
                    <div className="stage-copy">
                        <div className="stage-copy-main">
                            <h1>{t("home.hero.title")}</h1>
                            <p className="lead">{t("home.hero.lead")}</p>
                            <div className="stage-actions">
                                <Button type="primary" size="large" onClick={() => navigate("/canvas")}>
                                    {t("home.hero.primary")}
                                </Button>
                                <Button size="large" onClick={() => navigate("/image")}>
                                    {t("home.hero.studioAction")}
                                </Button>
                                <Button size="large" onClick={() => navigate("/agent")}>
                                    {t("home.hero.agentAction")}
                                </Button>
                            </div>
                        </div>
                        <ul className="stage-notes">
                            {heroNotes.map((note) => (
                                <li key={note}>{note}</li>
                            ))}
                        </ul>
                    </div>
                    <MiniCanvas />
                </div>
                <nav className="index" aria-label={t("home.index.label")}>
                    <div className="wrap">
                        <ol>
                            {indexItems.map((item) => (
                                <li key={item.href}>
                                    <a href={item.href}>
                                        <span className="index-no">{item.no}</span>
                                        <span>{item.title}</span>
                                    </a>
                                </li>
                            ))}
                        </ol>
                    </div>
                </nav>
            </section>

            <section className="section" id="studios">
                <div className="wrap">
                    <div className="section-head">
                        <div className="section-title">
                            <span className="section-no">01</span>
                            <h2>{t("home.studios.title")}</h2>
                        </div>
                        <p className="lead">{t("home.studios.lead")}</p>
                    </div>
                    <ul className="studio-grid">
                        {studios.map((studio) => {
                            const Icon = STUDIO_ICONS[studio.slug] ?? Maximize2;
                            return (
                                <li className="studio-card" key={studio.slug}>
                                    <div className="studio-card-head">
                                        <span className="studio-card-title">
                                            <Icon aria-hidden="true" />
                                            <span>{studio.name}</span>
                                        </span>
                                        <span className="studio-card-badge">{studio.badge}</span>
                                    </div>
                                    <div className="studio-card-body">
                                        <p>{studio.text}</p>
                                        <ul className="chips">
                                            {studio.tags.map((tag) => (
                                                <li className="chip" key={tag}>
                                                    {tag}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                    <Link to={studio.slug === "prompts" ? "/assets?tab=prompts" : `/${studio.slug}`} className="studio-card-foot">
                                        <span>{studio.action}</span>
                                        <ArrowRight aria-hidden="true" />
                                    </Link>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            </section>

            <section className="shot">
                <div className="wrap">
                    <div className="shot-head">
                        <div className="section-title">
                            <span className="section-no">{t("home.shot.kicker")}</span>
                            <h2>{t("home.shot.title")}</h2>
                        </div>
                        <p className="lead">{t("home.shot.lead")}</p>
                    </div>
                    <figure className="shot-frame">
                        <img src={shotSrc} width={2000} height={1111} alt={t("home.shot.alt")} loading="lazy" decoding="async" />
                        <figcaption>{t("home.shot.caption")}</figcaption>
                    </figure>
                </div>
            </section>

            <section className="section" id="canvas">
                <div className="wrap">
                    <div className="section-head">
                        <div className="section-title">
                            <span className="section-no">02</span>
                            <h2>{t("home.chain.title")}</h2>
                        </div>
                        <p className="lead">{t("home.chain.lead")}</p>
                    </div>
                    <ol className="steps">
                        {steps.map((step) => (
                            <li key={step.title}>
                                <h3>{step.title}</h3>
                                <p>{step.text}</p>
                            </li>
                        ))}
                    </ol>
                    <div className="canvas-subhead">
                        <h3>{t("home.nodes.title")}</h3>
                        <p>{t("home.nodes.lead")}</p>
                    </div>
                    <ul className="node-shelf">
                        {nodes.map((node, index) => {
                            const Icon = NODE_ICONS[index] ?? Settings2;
                            return (
                                <li className="node-card" key={node.name}>
                                    <div className="node-card-head">
                                        <Icon aria-hidden="true" />
                                        <span>{node.name}</span>
                                    </div>
                                    <p>{node.text}</p>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            </section>

            <section className="section" id="capabilities">
                <div className="wrap">
                    <div className="section-head">
                        <div className="section-title">
                            <span className="section-no">03</span>
                            <h2>{t("home.params.title")}</h2>
                        </div>
                        <p className="lead">{t("home.params.lead")}</p>
                    </div>
                    <ul className="params">
                        {params.map((row) => (
                            <li key={row.name}>
                                <span className="param-name">{row.name}</span>
                                <span className="chips">
                                    {row.items.map((item) => (
                                        <span className="chip" key={item}>
                                            {item}
                                        </span>
                                    ))}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            </section>

            <section className="local" id="local">
                <div className="wrap">
                    <span className="section-no">04</span>
                    <p className="statement">{t("home.local.statement")}</p>
                    <ul className="facts">
                        {facts.map((fact) => (
                            <li key={fact}>{fact}</li>
                        ))}
                    </ul>
                </div>
            </section>

            <section className="section">
                <div className="wrap close">
                    <div className="section-title">
                        <span className="section-no">{t("home.close.kicker")}</span>
                        <h2>{t("home.close.title")}</h2>
                        <p className="lead">{t("home.close.lead")}</p>
                    </div>
                    <div className="close-actions">
                        <Button type="primary" size="large" onClick={() => navigate("/canvas")}>
                            {t("home.close.action")}
                        </Button>
                        <Button size="large" onClick={() => navigate("/image")}>
                            {t("home.hero.studioAction")}
                        </Button>
                        <Button size="large" onClick={() => navigate("/agent")}>
                            {t("home.hero.agentAction")}
                        </Button>
                    </div>
                </div>
            </section>

            <footer className="site-foot">
                <div className="wrap foot-grid">
                    <div className="foot-brand">
                        <img src={`${baseUrl}logo-wordmark.svg`} alt={t("meta.title")} />
                        <p>{t("home.foot.tagline")}</p>
                    </div>
                    <nav className="foot-links">
                        <Link to="/canvas">{t("navigation.canvas")}</Link>
                        <Link to="/image">{t("navigation.image")}</Link>
                        <Link to="/agent">{t("navigation.agent")}</Link>
                        <Link to="/assets">{t("navigation.assets")}</Link>
                        <Link to="/changelog">{t("changelog.entry")}</Link>
                        <a href={REPO_URL} target="_blank" rel="noreferrer">
                            GitHub
                        </a>
                    </nav>
                    <div className="foot-note">
                        <a href={PHOTO_URL} target="_blank" rel="noreferrer">
                            {t("home.foot.credit")}
                        </a>
                        <span>{t("home.foot.rights")}</span>
                    </div>
                </div>
            </footer>
        </main>
    );
}
