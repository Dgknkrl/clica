using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Setup
{
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\TermHub";
    static readonly string InstallDir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "TermHub");
    static readonly string AppFile = Path.Combine(InstallDir, "TermHub.exe");
    static readonly string Uninstaller = Path.Combine(InstallDir, "Uninstall.exe");
    static readonly string Shortcut = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.Programs), "TermHub.lnk");

    [STAThread]
    static int Main(string[] args)
    {
        bool uninstall = args.Length == 1 && args[0] == "/uninstall";
        string action = uninstall ? "TermHub kaldırılsın mı?" : "TermHub 0.1.0 kurulsun mu?";
        if (MessageBox.Show(action, "TermHub", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
            return 0;

        try
        {
            if (uninstall)
            {
                File.Delete(AppFile);
                File.Delete(Shortcut);
                Registry.CurrentUser.DeleteSubKey(UninstallKey, false);
                try { File.Delete(Uninstaller); } catch (IOException) { }
                MessageBox.Show("TermHub kaldırıldı.", "TermHub");
                return 0;
            }

            Directory.CreateDirectory(InstallDir);
            using (Stream app = Assembly.GetExecutingAssembly().GetManifestResourceStream("TermHub.exe"))
                WriteFile(app, AppFile);
            using (Stream setup = File.OpenRead(Application.ExecutablePath))
                WriteFile(setup, Uninstaller);

            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            Directory.CreateDirectory(Path.GetDirectoryName(Shortcut));
            dynamic shortcut = shell.CreateShortcut(Shortcut);
            shortcut.TargetPath = AppFile;
            shortcut.WorkingDirectory = InstallDir;
            shortcut.Save();

            using (RegistryKey entry = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                entry.SetValue("DisplayName", "TermHub");
                entry.SetValue("DisplayVersion", "0.1.0");
                entry.SetValue("DisplayIcon", AppFile);
                entry.SetValue("InstallLocation", InstallDir);
                entry.SetValue("UninstallString", "\"" + Uninstaller + "\" /uninstall");
                entry.SetValue("NoModify", 1);
                entry.SetValue("NoRepair", 1);
            }

            if (MessageBox.Show("Kurulum tamamlandı. TermHub açılsın mı?", "TermHub",
                MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                Process.Start(AppFile);
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "TermHub", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static void WriteFile(Stream source, string destination)
    {
        string staged = Path.Combine(InstallDir, Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (FileStream output = File.Create(staged))
                source.CopyTo(output);
            if (File.Exists(destination))
                File.Replace(staged, destination, null);
            else
                File.Move(staged, destination);
        }
        finally
        {
            File.Delete(staged);
        }
    }
}