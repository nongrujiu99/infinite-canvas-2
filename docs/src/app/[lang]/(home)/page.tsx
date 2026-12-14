import Link from 'next/link';
import { ArrowUpRight, BookOpen, Bot, Database, Image as ImageIcon, Workflow } from 'lucide-react';
import { appNames } from '@/lib/shared';
import { localizePath, type Locale } from '@/lib/i18n';
import type { Metadata } from 'next';

const messages = {
  en: {
    eyebrow: 'Official Documentation',
    center: 'Documentation Center',
    description:
      'A local-first multimodal AI creation suite in the browser — unifying node-based workflows, product image studio, conversational agent, and asset management.',
    quickStart: 'Quick Start',
    features: 'Explore Features',
    manual: 'Node Guide',
    sections: [
      ['Infinite Canvas', 'Compose text, image, video, audio, and config nodes with batch generation and upscaling.', '/docs/canvas/canvas-node-manual'],
      ['Image Studio', 'Dedicated Product Scene and Freeform modes with visual recipes, framing canvas, and alpha output.', '/docs/overview/features'],
      ['Agent & Assets', 'Multi-step tool orchestration, reusable local media library, and prompt templates with ZIP transfer.', '/docs/overview/features'],
      ['Local-First & Cloud Sync', 'Browser-native storage with direct provider requests, optional WebDAV, and Cloudflare D1/R2 sync.', '/docs/development/local-development'],
    ],
  },
  'zh-CN': {
    eyebrow: '官方文档中心',
    center: '产品与开发文档',
    description:
      '本地优先的浏览器端多模态 AI 创作套件——将无限画布连线编排、图像工作台、对话工作台与资产管理融为一体。',
    quickStart: '快速开始',
    features: '功能全景',
    manual: '节点操作手册',
    sections: [
      ['无限画布', '自由连接文本、图片、视频、音频与生成配置节点，支持批量生成、分组编排与 AI 超分放大。', '/docs/canvas/canvas-node-manual'],
      ['图像工作台', '「产品场景」与「自由生图」双入口隔离，覆盖视觉配方、自由构图舞台、@ 引用反推与透明底输出。', '/docs/overview/features'],
      ['对话工作台与我的资产', '支持多步工具编排与会话结果隔离，统一管理本地素材、提示词库与带封面图 ZIP 导入导出。', '/docs/overview/features'],
      ['本地优先与云同步', '浏览器本地存储与直连模型接口，按需接入 WebDAV、Cloudflare Workers + D1/R2 共享同步。', '/docs/development/local-development'],
    ],
  },
};

const sectionIcons = [Workflow, ImageIcon, Bot, Database];

export default async function HomePage({ params }: PageProps<'/[lang]'>) {
  const { lang } = await params;
  const locale = lang as Locale;
  const text = messages[locale];

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-5 py-14 md:px-10 md:py-24">
      <section className="max-w-3xl">
        <p className="text-sm font-medium tracking-wide text-fd-muted-foreground uppercase">{text.eyebrow}</p>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight leading-tight text-fd-foreground md:text-6xl">
          {appNames[locale]}
          <span className="mt-1 block text-fd-muted-foreground">{text.center}</span>
        </h1>
        <p className="mt-6 max-w-2xl text-base leading-8 text-fd-muted-foreground">{text.description}</p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href={localizePath(locale, '/docs/overview/quick-start')}
            className="inline-flex items-center gap-2 rounded-lg bg-fd-primary px-4 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
          >
            <BookOpen className="size-4" />
            {text.quickStart}
          </Link>
          <Link
            href={localizePath(locale, '/docs/overview/features')}
            className="inline-flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium text-fd-foreground transition-colors hover:bg-fd-accent"
          >
            {text.features}
            <ArrowUpRight className="size-4" />
          </Link>
          <Link
            href={localizePath(locale, '/docs/canvas/canvas-node-manual')}
            className="inline-flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium text-fd-muted-foreground transition-colors hover:bg-fd-accent hover:text-fd-foreground"
          >
            {text.manual}
          </Link>
        </div>
      </section>

      <section className="mt-16 grid gap-4 sm:grid-cols-2">
        {text.sections.map(([title, description, href], index) => {
          const Icon = sectionIcons[index];
          return (
            <Link
              key={title}
              href={localizePath(locale, href)}
              className="group rounded-xl border p-6 transition-colors hover:border-fd-primary/40 hover:bg-fd-accent/40"
            >
              <Icon className="size-5 text-fd-primary" />
              <h2 className="mt-5 flex items-center gap-1.5 font-semibold text-fd-foreground">
                {title}
                <ArrowUpRight className="size-3.5 text-fd-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </h2>
              <p className="mt-2 text-sm leading-6 text-fd-muted-foreground">{description}</p>
            </Link>
          );
        })}
      </section>
    </main>
  );
}

export async function generateMetadata({ params }: PageProps<'/[lang]'>): Promise<Metadata> {
  const { lang } = await params;
  const locale = lang as Locale;
  const text = messages[locale];

  return {
    title: `${appNames[locale]} · ${text.center}`,
    description: text.description,
    alternates: { languages: { en: '/', 'zh-CN': '/zh-CN' } },
  };
}
