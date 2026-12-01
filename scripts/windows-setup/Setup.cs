using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

internal static class Setup
{
    private const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\TermHub";
    private const string App = "termhub.exe";
    private const string Uninstaller = "TermHub-Kaldir.exe";
    private static readonly string Programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
    private static readonly string Shortcut = Path.Combine(Programs, "TermHub.lnk");
    private static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            if (args.Length == 1 && args[0] == "/uninstall")
                Uninstall();
            else
                Application.Run(CreateWizard());
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "TermHub Kurulumu", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static Form CreateWizard()
    {
        var window = new Form {
            Text = "TermHub 0.1.0 Kurulum Sihirbazı", ClientSize = new Size(565, 260),
            StartPosition = FormStartPosition.CenterScreen, FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = false, Font = new Font("Segoe UI", 10)
        };
        var title = new Label { Left = 24, Top = 23, Width = 510, Height = 33, Font = new Font("Segoe UI", 16) };
        var description = new Label { Left = 26, Top = 66, Width = 510, Height = 52 };
        var directory = new TextBox { Left = 26, Top = 123, Width = 405 };
        var browse = new Button { Left = 440, Top = 121, Width = 96, Height = 29, Text = "Gözat…" };
        var shortcut = new CheckBox { Left = 26, Top = 164, Width = 510, Height = 26, Text = "Başlat menüsüne kısayol ekle", Checked = true };
        var back = new Button { Left = 231, Top = 215, Width = 96, Height = 31, Text = "Geri" };
        var next = new Button { Left = 335, Top = 215, Width = 96, Height = 31 };
        var cancel = new Button { Left = 440, Top = 215, Width = 96, Height = 31, Text = "İptal", DialogResult = DialogResult.Cancel };
        window.Controls.AddRange(new Control[] { title, description, directory, browse, shortcut, back, next, cancel });
        window.AcceptButton = next;
        window.CancelButton = cancel;
        string previous = InstalledPath();
        directory.Text = previous ?? Path.Combine(Local, "Programs", "TermHub");
        directory.ReadOnly = previous != null;
        int step = 0;
        Action render = delegate {
            title.Text = new[] { "TermHub’a hoş geldiniz", "Kurulum klasörü", "Kurulum tamamlandı" }[step];
            description.Text = new[] {
                "TermHub bu Windows kullanıcısı için kurulacak. Devam etmek için İleri’ye tıklayın.",
                previous == null ? "TermHub’ın kurulacağı klasörü seçin." : "Mevcut kurulum seçili klasörde güncellenecek.",
                "TermHub kullanıma hazır. Uygulamayı başlatmak için aşağıdaki seçeneği işaretleyin."
            }[step];
            next.Text = new[] { "İleri", "Kur", "Bitir" }[step];
            directory.Visible = browse.Visible = back.Visible = step == 1;
            browse.Enabled = previous == null;
            shortcut.Visible = step != 0;
            cancel.Visible = step != 2;
        };
        browse.Click += delegate {
            using (var picker = new FolderBrowserDialog()) {
                picker.Description = "TermHub için bir kurulum klasörü seçin.";
                picker.SelectedPath = directory.Text;
                if (picker.ShowDialog(window) == DialogResult.OK) directory.Text = picker.SelectedPath;
            }
        };
        back.Click += delegate { step = 0; render(); };
        next.Click += delegate {
            try
            {
                if (step == 0) { step = 1; render(); return; }
                if (step == 1)
                {
                    directory.Text = Install(directory.Text, shortcut.Checked);
                    shortcut.Text = "TermHub’ı şimdi başlat";
                    shortcut.Checked = true;
                    step = 2;
                    render();
                    return;
                }
                if (shortcut.Checked)
                    Process.Start(new ProcessStartInfo(Path.Combine(directory.Text, App)) {
                        UseShellExecute = false, WorkingDirectory = directory.Text
                    });
                window.Close();
            }
            catch (Exception ex) { MessageBox.Show(window, ex.Message, window.Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        };
        render();
        return window;
    }

    private static string InstalledPath()
    {
        using (var key = Registry.CurrentUser.OpenSubKey(Key))
            return key == null ? null : key.GetValue("InstallLocation") as string;
    }

    private static string ValidateFolder(string value)
    {
        value = value.Trim();
        if (value.Length < 4 || !char.IsLetter(value[0]) || value[1] != ':' || value[2] != '\\')
            throw new IOException("Yerel diskte bir kurulum klasörü seçin.");
        string path = Path.GetFullPath(value).TrimEnd('\\');
        if (path.Length <= 3)
            throw new IOException("Diskin kökü yerine bir alt klasör seçin.");
        for (var folder = new DirectoryInfo(path); folder != null; folder = folder.Parent)
        {
            if (folder.Exists && (folder.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Kurulum için yönlendirme içermeyen bir klasör seçin.");
        }
        return path;
    }

    private static string Install(string value, bool createShortcut)
    {
        string path = ValidateFolder(value);
        string previous = InstalledPath();
        bool update = string.Equals(previous, path, StringComparison.OrdinalIgnoreCase);
        if (!update && Directory.Exists(path) && Directory.GetFileSystemEntries(path).Length != 0)
            throw new IOException("Boş bir kurulum klasörü seçin veya yeni bir klasör oluşturun.");
        if (previous != null && !update)
            throw new IOException("Konumu değiştirmek için mevcut TermHub kurulumunu kaldırın.");
        if (string.Equals(path, Path.Combine(Local, "com.termhub.desktop"), StringComparison.OrdinalIgnoreCase))
            throw new IOException("Uygulama verileri klasörünün dışında bir konum seçin.");

        Directory.CreateDirectory(path);
        string stagedApp = Path.Combine(path, Guid.NewGuid().ToString("N") + ".tmp");
        string stagedSetup = Path.Combine(path, Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            using (var source = Assembly.GetExecutingAssembly().GetManifestResourceStream("TermHub.Payload"))
            using (var output = new FileStream(stagedApp, FileMode.CreateNew, FileAccess.Write))
                source.CopyTo(output);
            File.Copy(Application.ExecutablePath, stagedSetup);
            Publish(stagedApp, Path.Combine(path, App));
            Publish(stagedSetup, Path.Combine(path, Uninstaller));
        }
        finally
        {
            File.Delete(stagedApp);
            File.Delete(stagedSetup);
        }

        using (var key = Registry.CurrentUser.CreateSubKey(Key))
        {
            key.SetValue("DisplayName", "TermHub");
            key.SetValue("Publisher", "TermHub");
            key.SetValue("DisplayVersion", "0.1.0");
            key.SetValue("InstallLocation", path);
            key.SetValue("DisplayIcon", Path.Combine(path, App));
            key.SetValue("UninstallString", "\"" + Path.Combine(path, Uninstaller) + "\" /uninstall");
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        if (createShortcut)
        {
            var shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic link = ((dynamic)shell).CreateShortcut(Shortcut);
            link.TargetPath = Path.Combine(path, App);
            link.WorkingDirectory = path;
            link.Save();
        }
        else if (update)
            File.Delete(Shortcut);
        return path;
    }

    private static void Publish(string source, string destination)
    {
        if (File.Exists(destination))
            File.Replace(source, destination, null);
        else
            File.Move(source, destination);
    }

    private static void Uninstall()
    {
        string previous = InstalledPath();
        if (previous == null) throw new IOException("TermHub kurulumu bulunamadı.");
        string path = ValidateFolder(previous);
        string installedUninstaller = Path.Combine(path, Uninstaller);
        if (string.Equals(Application.ExecutablePath, installedUninstaller, StringComparison.OrdinalIgnoreCase))
        {
            string copy = Path.Combine(Path.GetTempPath(), "TermHub-" + Guid.NewGuid().ToString("N") + ".exe");
            File.Copy(Application.ExecutablePath, copy);
            Process.Start(new ProcessStartInfo(copy, "/uninstall") { UseShellExecute = false });
            return;
        }
        if (MessageBox.Show("TermHub kaldırılsın mı? Çalışma alanı verileri korunacak.", "TermHub",
            MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        File.Delete(Path.Combine(path, App));
        File.Delete(installedUninstaller);
        File.Delete(Shortcut);
        Registry.CurrentUser.DeleteSubKey(Key, false);
        if (Directory.Exists(path) && Directory.GetFileSystemEntries(path).Length == 0)
            Directory.Delete(path);
        MessageBox.Show("TermHub kaldırıldı.", "TermHub", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }
}
