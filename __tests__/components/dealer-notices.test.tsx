// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { DealerNoticePreview } from "@/components/admin/dealer-notice-preview";

it("previews recipient, revised first payment and link behaviour without enabling delivery", () => {
  const row = {
    dealer: "Example Motors",
    recipient: "owner@example.invalid",
    first: "2 January 2027",
    link: "Use original invitation",
    key: "changed",
    at: "2026-12-17T13:00:00Z",
    text: "Your free grant was extended.",
    status: "Preview only" as const,
    kind: "extension" as const,
  };
  render(
    <DealerNoticePreview rows={[row, { ...row, key: "second", kind: "grace", dealer: "Sample Cars" }]} />,
  );
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "extension" } });
  expect(screen.queryByText("Sample Cars")).toBeNull();
  fireEvent.click(screen.getByText("Example Motors"));
  expect(screen.getByText(row.recipient)).toBeVisible();
  expect(screen.getByText(row.first)).toBeVisible();
  expect(screen.getByText(row.link)).toBeVisible();
  expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
  fireEvent.change(screen.getByLabelText("Find dealer"), { target: { value: "other" } });
  expect(screen.getByText(/No eligible notices/)).toBeVisible();
});
