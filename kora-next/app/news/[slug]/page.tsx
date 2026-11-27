import type { Metadata } from "next";
import ShareButtons from "@/components/ShareButtons";
import { fallbackNews, getArticle, getNews } from "@/lib/data";

export const revalidate = 300;

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams() {
  try {
    const news = await getNews(20);
    return news.map((n) => ({ slug: n.slug }));
  } catch {
    return fallbackNews.map((n) => ({ slug: n.slug }));
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const article = (await getArticle(slug)) || fallbackNews[0];
  return {
    title: article.title.slice(0, 80),
    description: article.excerpt,
    openGraph: { title: article.title, description: article.excerpt, images: article.image ? [article.image] : [], type: "article" },
    alternates: { canonical: `/news/${slug}` },
  };
}

export default async function ArticlePage({ params }: Props) {
  const { slug } = await params;
  const article = (await getArticle(slug)) || fallbackNews[0];

  return (
    <div className="container">
      <article className="article">
        <span className="tag">{article.source}</span>
        <h1>{article.title}</h1>
        <div className="meta">{article.date} · yallaakora</div>
        {article.image ? <img src={article.image} alt={article.title} /> : null}
        {article.body.map((p, i) => <p key={i}>{p}</p>)}
        <ShareButtons title={article.title} />
        {article.link ? (
          <p><a className="btn" href={article.link} target="_blank" rel="noopener noreferrer">الخبر الأصلي ↗</a></p>
        ) : null}
        <p><a href="/news" style={{ color: "var(--primary)", fontWeight: 800 }}>← العودة للأخبار</a></p>
      </article>
    </div>
  );
}
