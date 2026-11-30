// @vitest-environment jsdom
import { useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StockWorkerPageLock } from "@/app/(admin)/admin/stock-reviews/worker-page-lock";

function Fixture({ active = true, click = vi.fn() }: { active?: boolean; click?: () => void }) {
  const footer = useRef<HTMLElement>(null);
  return <>
    <section data-testid="results"><button onClick={click}>Edit result</button></section>
    <footer ref={footer}><button onClick={click}>Stop safely</button></footer>
    {active && <StockWorkerPageLock footer={footer} />}
  </>;
}

afterEach(cleanup);
describe("live stock queue", () => {
  it("isolates the background immediately, retains footer actions and restores interaction", () => {
    const click = vi.fn();
    const view = render(<Fixture click={click}/>);
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(screen.getByTestId("results")).toHaveAttribute("inert");
    expect(screen.queryByText("Dealer queue")).toBeNull();
    fireEvent.click(screen.getByText("Edit result"));
    expect(click).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Stop safely"));
    expect(click).toHaveBeenCalledTimes(1);
    view.rerender(<Fixture click={click} active={false}/>);
    expect(document.documentElement.style.overflow).not.toBe("hidden");
    expect(screen.getByTestId("results")).not.toHaveAttribute("inert");
    expect(screen.queryByText("Dealer queue")).toBeNull();
    fireEvent.click(screen.getByText("Edit result"));
    expect(click).toHaveBeenCalledTimes(2);
  });
});
