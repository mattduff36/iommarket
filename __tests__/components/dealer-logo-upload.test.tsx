// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DealerLogoUpload } from "@/app/(public)/dealer/profile/dealer-logo-upload";
import { DealerLogo } from "@/components/dealers/dealer-logo";
import { DEALER_LOGO_MAX_FILE_SIZE_BYTES } from "@/lib/upload/dealer-logo";

vi.mock("next/image", () => ({
  default: ({ alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) => (
    <img alt={alt} {...props} />
  ),
}));

describe("DealerLogo delivery", () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

  const logoUrl = "https://res.cloudinary.com/demo/image/upload/dealer-logo.png";

  it("keeps the protected image visible without a separate server-rendered preload", () => {
    const html = renderToStaticMarkup(<DealerLogo dealerName="Northshore Motors" logoUrl={logoUrl} />);
    const document = new DOMParser().parseFromString(html, "text/html");
    expect(document.querySelector('img[alt="Northshore Motors logo"]')?.getAttribute("src"))
      .toBe(`/api/media/cloudinary-ref?url=${encodeURIComponent(logoUrl)}`);
    expect(document.querySelector('link[rel="preload"][as="image"]')).toBeNull();
  });

  it("shows the dealer initial if the visible protected image fails", () => {
    render(<DealerLogo dealerName="Northshore Motors" logoUrl={logoUrl} />);
    fireEvent.error(screen.getByAltText("Northshore Motors logo"));
    expect(screen.getByLabelText("No logo for Northshore Motors").textContent).toBe("N");
  });

  it("keeps initials visible while offline and during its one managed-logo retry", () => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    render(<DealerLogo dealerName="Northshore Motors" logoUrl={logoUrl} />);
    fireEvent.error(screen.getByRole("img"));
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByRole("img", { hidden: true })).toBeNull();
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    const retry = screen.getByRole("img", { hidden: true });
    expect(retry.getAttribute("src")).toMatch(/&retry=1$/);
    expect(screen.getByLabelText("No logo for Northshore Motors")).toBeTruthy();
    fireEvent.load(retry);
    expect(screen.queryByLabelText("No logo for Northshore Motors")).toBeNull();
    expect(screen.getByRole("img")).toBe(retry);
    fireEvent.error(retry);
    act(() => vi.advanceTimersByTime(30000));
    expect(screen.queryByRole("img", { hidden: true })).toBeNull();
  });

  it("cancels stale retries when the logo changes and leaves external fallbacks in place", () => {
    vi.useFakeTimers();
    const view = render(<DealerLogo dealerName="Dealer" logoUrl={logoUrl} />);
    fireEvent.error(screen.getByRole("img"));
    view.rerender(<DealerLogo dealerName="Dealer" logoUrl="https://example.com/logo.png" />);
    expect(screen.getByRole("img").getAttribute("src")).toBe("https://example.com/logo.png");
    fireEvent.error(screen.getByRole("img"));
    act(() => vi.advanceTimersByTime(30000));
    fireEvent(window, new Event("online"));
    expect(screen.queryByRole("img", { hidden: true })).toBeNull();
    expect(screen.getByLabelText("No logo for Dealer")).toBeTruthy();
  });
});

describe("DealerLogoUpload", () => {
  afterEach(() => cleanup());

  it("shows the required empty logo upload prompt with a clear accessible name", () => {
    render(
      <DealerLogoUpload
        dealerName="Northshore Motors"
        logoUrl={null}
        onLogoChange={vi.fn()}
      />,
    );

    expect(screen.getByText("Click here to upload your logo*")).not.toBeNull();
    expect(
      screen.getByLabelText("Upload dealer logo").getAttribute("type"),
    ).toBe("file");
    expect(screen.getByLabelText("Upload dealer logo").getAttribute("aria-describedby")).toBe(
      "dealer-logo-guidance dealer-logo-error",
    );
    expect(screen.queryByText("Click here to upload an avatar image")).toBeNull();
    expect(screen.queryByText("Add your dealer logo")).toBeNull();
  });

  it("shows an existing logo with change and remove actions", () => {
    render(
      <DealerLogoUpload
        dealerName="Northshore Motors"
        logoUrl="https://example.com/legacy-logo.png"
        onLogoChange={vi.fn()}
      />,
    );

    expect(screen.getByAltText("Northshore Motors logo").getAttribute("src")).toBe(
      "https://example.com/legacy-logo.png",
    );
    expect(screen.getAllByText("Change logo")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Remove logo" })).not.toBeNull();
  });

  it("rejects invalid file types before upload", async () => {
    render(
      <DealerLogoUpload
        dealerName="Northshore Motors"
        logoUrl={null}
        onLogoChange={vi.fn()}
      />,
    );
    const input = screen.getByLabelText("Upload dealer logo");
    const invalidFile = new File(["<svg />"], "logo.svg", { type: "image/svg+xml" });

    fireEvent.change(input, { target: { files: [invalidFile] } });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Upload a PNG, JPG, GIF, or WebP image.",
    );
  });

  it("rejects oversized files before upload", async () => {
    render(
      <DealerLogoUpload
        dealerName="Northshore Motors"
        logoUrl={null}
        onLogoChange={vi.fn()}
      />,
    );
    const input = screen.getByLabelText("Upload dealer logo");
    const oversizedFile = new File(["logo"], "logo.png", { type: "image/png" });
    Object.defineProperty(oversizedFile, "size", {
      value: DEALER_LOGO_MAX_FILE_SIZE_BYTES + 1,
    });

    fireEvent.change(input, { target: { files: [oversizedFile] } });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Logo images must be 5 MB or smaller.",
    );
  });
});
