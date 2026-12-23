// Builds Windows' half of the window's own corners (native/windowShape.c, gcc)
// and the blur behind its title bar (native/windowGlass.cc, Microsoft's
// compiler: C++/WinRT) to dist/native/. Both compilers are on GitHub's Windows
// runners, which make every release; on another machine without them the app
// runs with Windows' own corners, or with nothing blurred. On a runner they
// have to build.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "dist", "native");
mkdirSync(dir, { recursive: true });

function built(name, without, make) {
  try {
    make(join(dir, name));
    console.log(`built ${name}`);
  } catch (e) {
    if (process.env.CI) throw e;
    console.warn(`no ${name} (${without})`);
  }
}

built("windowShape.node", "gcc needed: the window keeps Windows' own corners", (out) =>
  execFileSync("gcc", ["-shared", "-O2", "-s", "-std=c11", "-Wall", "-Wextra", "-Werror", "-static-libgcc", join(root, "native", "windowShape.c"), "-o", out, "-luser32", "-lgdi32", "-ldwmapi", "-luxtheme"], { stdio: "inherit" }),
);

built("windowGlass.node", "Visual Studio's C++ needed: nothing is blurred behind the title bar", (out) => {
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const vs = execFileSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
  if (!vs) throw new Error("no Visual Studio with C++");
  // /MT: nothing to install beside it. The obj and lib stay out of the app.
  const tmp = join(root, "node_modules", ".cache", "window-glass");
  mkdirSync(tmp, { recursive: true });
  const cl = `cl /nologo /std:c++20 /EHsc /O2 /MT /W3 /LD "${join(root, "native", "windowGlass.cc")}" "/Fo${tmp}\\\\" "/Fe${out}" /link "/IMPLIB:${join(tmp, "glass.lib")}" user32.lib dwmapi.lib ole32.lib oleaut32.lib runtimeobject.lib`;
  execFileSync(`"${join(vs, "VC", "Auxiliary", "Build", "vcvars64.bat")}" >nul && ${cl}`, { stdio: "inherit", shell: "cmd.exe" });
});
