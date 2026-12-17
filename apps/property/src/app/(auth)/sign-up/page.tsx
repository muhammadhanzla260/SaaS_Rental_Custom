import { redirect } from 'next/navigation';

/** The address people guess: sign-up lives at /register, as in the events app. */
export default function SignUpPage() {
  redirect('/register');
}
