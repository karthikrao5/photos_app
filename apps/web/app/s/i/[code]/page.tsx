import { RedeemLink } from '@/components/share/redeem-link';

export default async function InviteLinkPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <RedeemLink code={decodeURIComponent(code)} />;
}
