import type { EcomAngleId, EcomCategoryId } from "./categories";

export type EcomPalette = {
    name: string;
    /** 主色，占画面面积最大。 */
    main: string;
    /** 辅色，用于背景与承托面。 */
    sub: string;
    /** 点缀色，用于道具与高光。 */
    accent: string;
};

/** 风格分组，用于管理界面的分类筛选。 */
export type EcomStyleTag = "清新活力" | "简约时尚" | "干净" | "科技感";

/** 风格字段与 prompt 区块的对应关系，管理界面按这张表展示「这个参数会写进哪里」。 */
export type EcomStyleField = "scene" | "riser" | "lighting" | "composition" | "keywords" | "palettes" | "angles" | "avoid";

export type EcomStyle = {
    id: string;
    name: string;
    /** 中文说明，只用于界面展示，不进 prompt。 */
    note: string;
    tags: EcomStyleTag[];
    /** 英文场景描述，注入 prompt 的 Scene 区块。只写背景环境，不写承托物。 */
    scene: string;
    /**
     * 承托物（展示台 / 亚克力垫块 / 石膏台）描述，单独注入 Support 区块。
     * 空表示这个风格本身就是把产品直接放在场景表面上。
     * 独立成字段是为了能被工作台的「展示台」开关整体关掉 —— 混在 scene 里就没法干净地去掉。
     */
    riser?: string;
    /**
     * 这个风格的辨识度主要来自承托物（比如亚克力通透靠的就是那块亚克力台），
     * 关掉「展示台」后它就没有原有观感了，界面上要提前提示。
     */
    requiresRiser?: boolean;
    /** 英文光线描述，注入 prompt 的 Lighting 区块。 */
    lighting: string;
    /** 英文构图基线，参考图的构图拆解会覆盖这一字段。 */
    composition: string;
    /** 风格关键词。 */
    keywords: string[];
    /** 可选配色，每套覆盖环境色。 */
    palettes: EcomPalette[];
    /** 该风格推荐机位。 */
    angles: EcomAngleId[];
    /** 适配品类，用于推荐排序。 */
    fitCategories: EcomCategoryId[];
    /** 该风格的画面禁区。 */
    avoid: string[];
    /**
     * 配方封面图，只给界面看，不进 prompt。
     *
     * 两种来源：内置配方指向 `public/style-covers/*.webp`（真实的成品照）；
     * 自建配方存 ≤160px 的 data URL。工作台不再展示封面（配方列表只用名字标签），
     * 目前仅管理抽屉与配方编辑里做小图预览用。
     *
     * 不走图片存储：它不是用户素材，也不该被图片清理逻辑回收。
     */
    cover?: string;
    /** 内置风格只读，用户改动会写入覆盖层。 */
    builtIn: boolean;
    /** 是否在工作台可选。 */
    enabled: boolean;
};

const COMMON_3C_AVOID = ["extra buttons", "invented indicator lights", "changed key layout", "warped housing", "melted edges", "visible mold seams"];

export const ECOM_STYLES: EcomStyle[] = [
    {
        id: "acrylic-float",
        name: "亚克力通透",
        note: "透明亚克力台面加背光边缘，能突出金属倒角和灯效，适合做卖点图。",
        tags: ["干净", "简约时尚"],
        scene: "clean light grey seamless studio surface with a faint cool gradient",
        riser: "a solid clear acrylic block with crisp bevels and subtle refraction directly under the product",
        requiresRiser: true,
        lighting: "soft directional backlight passing through the acrylic, creating clean refractive highlights along its edges, 5500K",
        composition: "product centered with a soft grounded reflection below, minimal surroundings",
        keywords: ["clear acrylic", "edge-lit", "refraction", "premium tech accessory", "glossy reflection"],
        palettes: [
            { name: "通透灰", main: "#F2F5F7", sub: "#DDE4EA", accent: "#9AA7B2" },
            { name: "淡蓝", main: "#EEF6FA", sub: "#D2E6F0", accent: "#7FA9C0" },
        ],
        angles: ["three-quarter", "floating", "close-up"],
        fitCategories: ["mini-keyboard", "presenter", "audio", "power", "smart-home"],
        avoid: ["double reflection of the product", "milky acrylic", "reflection covering the product face", ...COMMON_3C_AVOID],
        cover: "/style-covers/acrylic-float.webp",
        builtIn: true,
        enabled: true,
    },
    {
        id: "desk-minimal",
        name: "桌面极简",
        note: "浅木桌面配柔和虚化的桌搭小物与绿植，真实工作位质感，适合桌搭类产品。",
        tags: ["简约时尚", "干净"],
        scene: "light oak desk surface, softly blurred minimalist desk accessories and hints of natural greenery near the outer edges, tidy workspace with no clutter",
        lighting: "soft window daylight from the left, natural falloff toward the right, 5400K",
        composition: "product in the near third of the frame, shallow depth of field, background clearly secondary",
        keywords: ["desk setup", "shallow depth of field", "real workspace", "warm wood", "editorial lifestyle"],
        palettes: [
            { name: "浅木", main: "#F3EDE4", sub: "#E0D2BE", accent: "#A8845A" },
            { name: "暖灰", main: "#F2F0EC", sub: "#DCD7CF", accent: "#9C948B" },
        ],
        angles: ["desk-scene", "high-45", "lifestyle"],
        fitCategories: ["mini-keyboard", "desk-accessory", "presenter", "remote", "audio"],
        avoid: ["messy desk clutter", "blurry product", "distracting background objects", ...COMMON_3C_AVOID],
        cover: "/style-covers/desk-minimal.webp",
        builtIn: true,
        enabled: true,
    },
    {
        id: "morandi-still",
        name: "莫兰迪静物",
        note: "低饱和藕粉与灰绿叠层，安静有调性，适合浅色小巧的产品。",
        tags: ["简约时尚"],
        scene: "muted dusty pink and greige matte geometric surfaces, one thin slate plate, quiet still-life arrangement",
        riser: "one matte plaster block",
        requiresRiser: true,
        lighting: "very soft diffused light, low contrast, 4900K slightly warm",
        composition: "layered planes forming depth, product as the focal point",
        keywords: ["morandi palette", "muted pastel", "layered geometry", "quiet still life", "soft matte surfaces"],
        palettes: [
            { name: "藕粉灰", main: "#F2E7E4", sub: "#DCC7C1", accent: "#A8837C" },
            { name: "灰绿", main: "#E8EBE6", sub: "#CBD3C7", accent: "#8A9587" },
        ],
        angles: ["three-quarter", "top-down", "close-up"],
        fitCategories: ["mini-keyboard", "audio", "presenter", "desk-accessory"],
        avoid: ["oversaturated color", "pink cast on the product", "busy composition", ...COMMON_3C_AVOID],
        cover: "/style-covers/morandi-still.webp",
        builtIn: true,
        enabled: true,
    },
    {
        id: "sunlight-window",
        name: "窗边日光",
        note: "白桌面配窗边纱帘散射日光与柔和叶影，有生活感的清新风，适合做种草图。",
        tags: ["清新活力"],
        scene: "warm white desk surface washed in soft morning window light, delicate leaf shadows falling across the surface",
        lighting: "warm directional morning sunlight diffused through an off-camera sheer curtain, visible soft shadow pattern, 5000K",
        composition: "product placed inside the sunlit patch, frame edges falling into soft shade",
        keywords: ["window light", "diffused sunlight", "natural shadow pattern", "warm morning", "lifestyle realism"],
        palettes: [
            { name: "暖白", main: "#FAF5EC", sub: "#EADFCB", accent: "#B09B72" },
            { name: "浅绿", main: "#F4F7EF", sub: "#DDE6D2", accent: "#8FA37E" },
        ],
        angles: ["desk-scene", "lifestyle", "in-hand"],
        fitCategories: ["desk-accessory", "mini-keyboard", "presenter", "remote", "audio"],
        avoid: ["blown out highlights", "heavy yellow cast", "fake looking plants", ...COMMON_3C_AVOID],
        cover: "/style-covers/sunlight-window.webp",
        builtIn: true,
        enabled: true,
    },
];

/** 字段与 prompt 区块的映射，供管理界面展示「改这个参数会写到哪里」。 */
export const ECOM_STYLE_FIELD_MAP: { field: EcomStyleField; label: string; block: string; hint: string }[] = [
    { field: "scene", label: "场景描述", block: "[Scene]", hint: "环境、背景、道具。参考图的场景复刻会覆盖它。" },
    { field: "riser", label: "承托物", block: "[Support]", hint: "展示台/垫块描述，受「展示台」开关控制；留空表示产品直接放在场景表面上。" },
    { field: "lighting", label: "光线描述", block: "[Lighting]", hint: "光位、光质、色温。参考图的风格迁移会覆盖它。" },
    { field: "composition", label: "构图基线", block: "[Composition]", hint: "主体位置与留白。参考图的构图版式会覆盖它。" },
    { field: "keywords", label: "风格关键词", block: "[Style]", hint: "风格化词组，影响整体观感倾向。" },
    { field: "palettes", label: "配色方案", block: "[Color]", hint: "只改环境色，不改产品本体颜色。" },
    { field: "angles", label: "推荐机位", block: "[Camera]", hint: "保角模式下只作展示，不下发。" },
    { field: "avoid", label: "画面禁区", block: "[Avoid]", hint: "与全局禁用项合并后下发。" },
];

export const ECOM_STYLE_TAGS: EcomStyleTag[] = ["清新活力", "简约时尚", "干净", "科技感"];

/**
 * 默认配方：平台与场景移除后，视觉配方是唯一的观感来源，
 * 首次进来必须有确定的一套，否则生成按钮会一直是灰的。
 * 选「纯净白底」是因为它的画面最中性、最少假设，也最接近主图的标准交付。
 */
export const ECOM_DEFAULT_STYLE_ID = "sunlight-window";

export function findBuiltInStyle(id: string) {
    return ECOM_STYLES.find((item) => item.id === id);
}
