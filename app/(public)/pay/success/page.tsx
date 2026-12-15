import { hostedJobReference } from "@/lib/payments/hosted-job-reference";
import type { Metadata } from "next";
import { HostedPaymentReturn } from "@/components/payments/hosted-payment-return";
import { HostedPaymentConfirmation } from "@/components/payments/hosted-payment-confirmation";

export const metadata: Metadata = {
  title: "Payment confirmation",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PaymentSuccessPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const paymentjobref = hostedJobReference(await searchParams);
  const valid = paymentjobref !== undefined;
  return <HostedPaymentReturn outcome="success" paymentJobRef={valid ? paymentjobref : undefined}>
    {valid ? <HostedPaymentConfirmation paymentJobRef={paymentjobref} /> : null}
  </HostedPaymentReturn>;
}
