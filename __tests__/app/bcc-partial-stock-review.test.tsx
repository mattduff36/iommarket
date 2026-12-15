// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { PartialStockReview } from "@/app/(admin)/admin/stock-reviews/partial-stock-review";

it("shows failed page evidence and read-only observations with prices in pounds", () => {
  const plan = { partialReview: { code: "card", page: 1, vehicleId: "1234", attempts: 4,
    rows: [{ title: "Fiat 500", previous: 125000, current: 123400 }, { title: "Mini", previous: null, current: 99900 }] } };
  const { container } = render(<PartialStockReview plan={plan} />);
  expect(container.textContent).toContain("page 1 (vehicle 1234)");
  expect(container.textContent).toContain("Attempts made 4");
  expect(container.textContent).toContain("£1,250.00 to £1,234.00");
  expect(container.textContent).toContain("New vehicle £999.00");
  expect(screen.queryByRole("button")).toBeNull();
});

it("omits absent and malformed observations", () => {
  const { container, rerender } = render(<PartialStockReview plan={{ actions: [] }} />);
  expect(container.childElementCount).toBe(0);
  rerender(<PartialStockReview plan={{ partialReview: { code: "card", page: 1, rows: [{}] } }} />);
  expect(container.childElementCount).toBe(0);
});
