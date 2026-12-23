"""Выложить новую версию: python publish.py "что изменилось" """
import pathlib, re, subprocess, sys, time
root = pathlib.Path(__file__).parent
sw = root / "sw.js"
sw.write_text(re.sub(r"polotno-\d+'", f"polotno-{int(time.time())}'", sw.read_text("utf8"), count=1), "utf8", newline="\n")
msg = (sys.argv[1] if len(sys.argv) > 1 else "Обновление") + "\n\nCo-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
for c in (["add", "-A"], ["commit", "-m", msg], ["push"]):
    subprocess.run(["git", "-C", str(root), *c], check=True)
