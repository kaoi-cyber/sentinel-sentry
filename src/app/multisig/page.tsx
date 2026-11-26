import { redirect } from "next/navigation";

// The co-signer is now the home page; keep old links working.
export default function MultisigPage() {
  redirect("/");
}
