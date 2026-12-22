import { PageView } from "@/components/PageView";

export default async function OnePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PageView id={id} />;
}
