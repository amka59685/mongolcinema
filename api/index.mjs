import { createApplication } from "../server.mjs";

export function createVercelHandler(options = {}) {
  let applicationPromise;

  async function handler(request, response) {
    try {
      if (!applicationPromise) {
        const dataDirectory = options.dataDirectory
          || process.env.DATA_DIR
          || (process.env.VERCEL ? "/tmp/mongolcinema" : undefined);
        applicationPromise = createApplication({ ...options, dataDirectory });
      }

      const { server } = await applicationPromise;
      server.emit("request", request, response);
    } catch (error) {
      console.error("Mongol Cinema function initialization failed:", error);
      if (response.headersSent) {
        response.end();
        return;
      }
      const needsAdminSetup = error.code === "ADMIN_BOOTSTRAP_REQUIRED";
      response.writeHead(needsAdminSetup ? 503 : 500, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({
        error: needsAdminSetup
          ? "Администраторын тохиргоо дутуу байна. Vercel орчинд ADMIN_EMAIL болон ADMIN_PASSWORD тохируулна уу."
          : "Серверийн тохиргоо буруу байна."
      }));
    }
  }

  handler.close = async () => {
    if (!applicationPromise) return;
    const application = await applicationPromise;
    application.database.close();
  };

  return handler;
}

export default createVercelHandler();
