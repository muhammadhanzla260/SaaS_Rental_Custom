import { redirect } from 'next/navigation';
import { getSession } from '@/server/context';
import { landingFor } from '@/server/landing';

export default async function Home() {
  const session = await getSession();
  if (!session?.user.emailVerified) redirect('/sign-in');
  redirect(await landingFor(session.user.id));
}
