using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Diagnostics;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class SetupProgram
{
    private const string AppId = "FeishuOpenClient";
    private const string AppName = "Feishu Open Client";
    private const string AppVersion = "__APP_VERSION__";
    private const string UninstallRegPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\FeishuOpenClient";

    [STAThread]
    private static int Main(string[] args)
    {
        bool silent = HasFlag(args, "/silent") || HasFlag(args, "/s") || HasFlag(args, "--silent");
        bool uninstall = HasFlag(args, "/uninstall") || HasFlag(args, "--uninstall") ||
            string.Equals(Path.GetFileName(Assembly.GetExecutingAssembly().Location), "uninstall.exe",
                StringComparison.OrdinalIgnoreCase);
        bool noShortcuts = HasFlag(args, "/no-shortcuts");
        bool noLaunch = HasFlag(args, "/no-launch");

        string dir = GetArg(args, "/dir=");
        if (dir == null) dir = GetArg(args, "--dir=");
        bool explicitDir = dir != null;
        if (dir == null)
        {
            // An uninstall.exe lives inside the install directory; use that location when
            // no explicit /dir was supplied (registry UninstallString has no /dir).
            if (string.Equals(Path.GetFileName(Assembly.GetExecutingAssembly().Location), "uninstall.exe",
                    StringComparison.OrdinalIgnoreCase))
                dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            else
                dir = DefaultInstallDir();
        }
        dir = Path.GetFullPath(dir);

        try
        {
            if (uninstall)
            {
                Console.WriteLine("[uninstall] dir=" + dir + " silent=" + silent);
                Uninstall(dir, silent);
                return 0;
            }
            Install(dir, silent, noShortcuts, noLaunch || silent);
            return 0;
        }
        catch (Exception ex)
        {
            if (!uninstall && !explicitDir && ex is UnauthorizedAccessException)
            {
                // DSH/agent sandboxes and some locked-down machines deny child exes writing to
                // LOCALAPPDATA. Fall back to a folder next to Setup.exe when no /dir was given.
                try
                {
                    string setupDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                    string fallback = Path.GetFullPath(Path.Combine(setupDir ?? ".", AppId));
                    if (!string.Equals(fallback, dir, StringComparison.OrdinalIgnoreCase))
                    {
                        Install(fallback, silent, noShortcuts, noLaunch || silent);
                        return 0;
                    }
                }
                catch (Exception ex2)
                {
                    ex = ex2;
                }
            }
            if (!silent)
            {
                MessageBox.Show("Feishu Open Client setup failed:\n\n" + ex.Message, AppName,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            Console.Error.WriteLine(ex.ToString());
            return 1;
        }
    }

    private static string DefaultInstallDir()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", AppId);
    }

    private static bool HasFlag(string[] args, string flag)
    {
        for (int i = 0; i < args.Length; i++)
        {
            if (string.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private static string GetArg(string[] args, string prefix)
    {
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i].StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                return args[i].Substring(prefix.Length).Trim('"');
        }
        return null;
    }

    private static void Install(string dir, bool silent, bool noShortcuts, bool noLaunch)
    {
        string setupExe = Assembly.GetExecutingAssembly().Location;
        // Some locked-down Windows setups deny unknown executables writing to the system
        // temp directory; stage the embedded zip inside the install directory instead.
        string tempZip = Path.Combine(dir, ".foc-payload.zip");

        try
        {
            if (Directory.Exists(dir))
            {
                bool ours = File.Exists(Path.Combine(dir, "VERSION.txt")) ||
                            File.Exists(Path.Combine(dir, "Feishu Open Client.cmd"));
                if (ours)
                {
                    Directory.Delete(dir, true);
                }
                else if (Directory.GetFileSystemEntries(dir).Length > 0)
                {
                    throw new Exception("The target directory exists and is not a Feishu Open Client install: " + dir);
                }
            }
            Directory.CreateDirectory(dir);

            using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            {
                if (res == null) throw new Exception("Embedded payload missing");
                using (FileStream fs = File.Create(tempZip)) res.CopyTo(fs);
            }
            ZipFile.ExtractToDirectory(tempZip, dir);

            string uninstallExe = Path.Combine(dir, "uninstall.exe");
            using (Stream us = Assembly.GetExecutingAssembly().GetManifestResourceStream("uninstall.exe"))
            {
                if (us == null) throw new Exception("Embedded uninstaller missing");
                using (FileStream uf = File.Create(uninstallExe)) us.CopyTo(uf);
            }

            string launcher = Path.Combine(dir, "Feishu Open Client.cmd");
            if (!noShortcuts)
            {
                try
                {
                    string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    CreateShortcut(Path.Combine(desktop, "Feishu Open Client.lnk"), launcher, dir,
                        "Feishu Open Client", Path.Combine(dir, "node.exe") + ",0");
                    string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                    string smDir = Path.Combine(programs, "Feishu Open Client");
                    Directory.CreateDirectory(smDir);
                    CreateShortcut(Path.Combine(smDir, "Feishu Open Client.lnk"), launcher, dir,
                        "Feishu Open Client", Path.Combine(dir, "node.exe") + ",0");
                    CreateShortcut(Path.Combine(smDir, "Uninstall Feishu Open Client.lnk"), uninstallExe, dir,
                        "Uninstall Feishu Open Client", Path.Combine(dir, "node.exe") + ",0", "/uninstall");
                }
                catch (Exception)
                {
                    // Shortcuts are best-effort; installation itself succeeded.
                }
            }

            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallRegPath))
                {
                    key.SetValue("DisplayName", AppName);
                    key.SetValue("DisplayVersion", AppVersion);
                    key.SetValue("Publisher", "Feishu Open Client (unofficial)");
                    key.SetValue("InstallLocation", dir);
                    key.SetValue("DisplayIcon", Path.Combine(dir, "node.exe"));
                    key.SetValue("UninstallString", "\"" + uninstallExe + "\" /uninstall");
                    key.SetValue("QuietUninstallString", "\"" + uninstallExe + "\" /uninstall /silent");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch (Exception ex)
            {
                // Best-effort: some locked-down machines deny unknown executables registry writes.
                Console.Error.WriteLine("Uninstall registry entry skipped: " + ex.Message);
            }

            if (!noLaunch)
            {
                bool launch = true;
                if (!silent)
                {
                    launch = MessageBox.Show("Feishu Open Client " + AppVersion + " is installed.\n\nLaunch it now?",
                        AppName, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes;
                }
                if (launch) LaunchApp(dir);
            }
            else if (!silent)
            {
                MessageBox.Show("Feishu Open Client " + AppVersion + " is installed to:\n\n" + dir,
                    AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }
        finally
        {
            try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
        }
    }

    private static void Uninstall(string dir, bool silent)
    {
        try
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            SafeDelete(Path.Combine(desktop, "Feishu Open Client.lnk"));
            string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            string smDir = Path.Combine(programs, "Feishu Open Client");
            try { if (Directory.Exists(smDir)) Directory.Delete(smDir, true); } catch { }

            try { Registry.CurrentUser.DeleteSubKeyTree(UninstallRegPath, false); } catch { }

            char sep = Path.DirectorySeparatorChar;
            string exePath = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
            bool inside = exePath.StartsWith(dir.TrimEnd(sep) + sep, StringComparison.OrdinalIgnoreCase);
            if (Directory.Exists(dir))
            {
                if (inside)
                {
                    // A running exe cannot delete its own directory on Windows. Relaunch a copy
                    // from the parent directory, let that copy delete the install directory.
                    string parent = Path.GetDirectoryName(dir.TrimEnd(sep));
                    if (string.IsNullOrEmpty(parent)) parent = Path.GetTempPath();
                    string copy = Path.Combine(parent, "foc-uninstall-" + Guid.NewGuid().ToString("N") + ".exe");
                    File.Copy(exePath, copy, true);
                    ProcessStartInfo psi = new ProcessStartInfo(copy,
                        "/uninstall /silent /dir=\"" + dir + "\"");
                    psi.CreateNoWindow = true;
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                    return;
                }
                // The self-relaunched copy may race the original uninstaller's exit while
                // its exe file is still locked; retry briefly until the lock is released.
                for (int attempt = 0; attempt < 20; attempt++)
                {
                    if (!Directory.Exists(dir)) break;
                    try { Directory.Delete(dir, true); break; }
                    catch (IOException) { System.Threading.Thread.Sleep(500); }
                    catch (UnauthorizedAccessException) { System.Threading.Thread.Sleep(500); }
                }
            }
            if (Path.GetFileName(exePath).StartsWith("foc-uninstall-", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    ProcessStartInfo cpsi = new ProcessStartInfo("cmd.exe",
                        "/c ping 127.0.0.1 -n 3 >nul & del /f /q \"" + exePath + "\"");
                    cpsi.CreateNoWindow = true;
                    cpsi.UseShellExecute = false;
                    Process.Start(cpsi);
                }
                catch { }
            }
            if (!silent)
            {
                MessageBox.Show("Feishu Open Client has been uninstalled.", AppName,
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }
        catch (Exception ex)
        {
            if (!silent)
            {
                MessageBox.Show("Uninstall failed:\n\n" + ex.Message, AppName,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            Console.Error.WriteLine(ex.ToString());
        }
    }

    private static void LaunchApp(string dir)
    {
        string launcher = Path.Combine(dir, "Feishu Open Client.cmd");
        ProcessStartInfo psi = new ProcessStartInfo(launcher);
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = true;
        Process.Start(psi);
    }

    private static void SafeDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void CreateShortcut(string lnkPath, string target, string workDir, string description,
        string iconPath, string arguments)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) return;
        object shell = Activator.CreateInstance(shellType);
        object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell,
            new object[] { lnkPath });
        Type t = shortcut.GetType();
        t.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { target });
        t.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workDir });
        t.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
        t.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconPath });
        if (arguments != null) t.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
        t.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
    }

    private static void CreateShortcut(string lnkPath, string target, string workDir, string description, string iconPath)
    {
        CreateShortcut(lnkPath, target, workDir, description, iconPath, null);
    }
}
