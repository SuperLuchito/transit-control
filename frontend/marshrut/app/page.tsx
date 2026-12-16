import { Monitoring } from "@/components/monitoring";
import { redirect } from "next/navigation";

export default function Home() {
  if (process.env.NEXT_PUBLIC_DEMO_BASE) return <Monitoring />;
  redirect("/monitoring");
}
