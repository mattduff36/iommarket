import { RemoteImageUnavailableError } from "@/lib/images/remote-image-error";

// Diagnostics are persisted in the report. Never include raw exceptions, headers,
// query strings or full source URLs in the text displayed to an administrator.
export function photoFailure(stage: "download" | "upload" | "save", error: unknown) {
  const text = error instanceof Error ? error.message : "";
  if (stage === "save") {
    if (/receipt|claimed for cleanup/i.test(text)) return "The upload receipt expired or was claimed for cleanup. Retry the gallery.";
    if (/changed during/i.test(text)) return "The listing changed while saving. Run a new scan.";
    if ((error as {code?:string})?.code === "P2002") return "A photo position or image identifier was already in use. Retry the gallery.";
    return "The database could not commit this gallery. Retry the gallery.";
  }
  if (stage === "download" && error instanceof RemoteImageUnavailableError) {
    if (error.status === 403) return "The dealer site denied access (403). Ask the dealer to allow access to this photo.";
    return "The file is missing from the dealer site (" + error.status + "). Ask the dealer to restore it or correct the link.";
  }
  if (text === "Placeholder") return "The dealer supplied a placeholder instead of a photo.";
  if (text === "Gallery deadline") return "The gallery exceeded the processing time limit. Retry the gallery.";
  if (/timed out/i.test(text)) return "The dealer site timed out. Retry later.";
  if (/redirects are not allowed/.test(text)) return "The photo link redirects. The dealer needs to provide a direct link.";
  if (/not resolve|ENOTFOUND|EAI_AGAIN/.test(text)) return "The photo host did not resolve to a public address.";
  if (/URL is invalid|public HTTPS/.test(text)) return "The dealer did not provide a valid public HTTPS photo link.";
  if (/file size|10MB|maximum size/i.test(text)) return "The image exceeds the file size limit. Ask for a smaller image.";
  if (/raster|format|invalid, unsupported|dimensions|metadata|empty file/i.test(text)) return "The image could not be processed. Check the format, dimensions and file contents.";
  if (/incomplete/.test(text) && stage==="download") return "The dealer site closed the download before it finished.";
  if (stage==="download") {
    const status=(error as {status?:number})?.status;
    if (typeof status==="number" && Number.isInteger(status)&&status>=400&&status<=599)
      return "The dealer image host returned HTTP "+status+". Retry later.";
    return "Could not complete the connection to the dealer image host. Retry later.";
  }
  if (/receipt|import path/i.test(text)) return "The import receipt could not be verified. Retry the upload.";
  if (/not configured/i.test(text)) return "ImageKit is not configured for this environment.";
  const status=/ImageKit .*\((\d{3}|network)\)/.exec(text)?.[1];
  if (status==="network") return "ImageKit did not respond. Retry the upload.";
  if (status) return "ImageKit could not verify the uploaded file (HTTP "+status+").";
  if (/ImageKit/.test(text)) return "ImageKit could not verify the stored file. Retry the upload.";
  return "The image was downloaded but could not be imported. Retry the upload.";
}

export function photoIssue(stage:"download"|"upload",error:unknown,url:string,position:number) {
  const name=url.split(/[?#]/,1)[0].split("/").pop();
  const file=name && /^[a-z0-9_.-]{1,90}\.(?:jpe?g|webp|png|avif|gif)$/i.test(name) ? " ("+name+")" : "";
  return "Photo "+position+file+" · "+photoFailure(stage,error);
}
