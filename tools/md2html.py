"""docs/<NAME>.md -> docs/<NAME>.html (styled), for tools/md2pdf.js. Usage: python tools/md2html.py MILESTONE6"""
import sys, os, markdown
d = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs")
md = open(os.path.join(d, sys.argv[1] + ".md")).read()
css = """body{font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:11px;line-height:1.45;color:#1d232a;margin:0}
h1{font-size:20px;border-bottom:2px solid #2fb67a;padding-bottom:4px}h2{font-size:15px;margin-top:18px;color:#16324a}
table{border-collapse:collapse;width:100%;margin:6px 0;font-size:9.5px;page-break-inside:avoid}th,td{border:1px solid #cfd6dc;padding:3px 5px;text-align:left}
th{background:#eef3f6}img{max-width:100%;page-break-inside:avoid;display:block;margin:6px auto}code{background:#f1f3f5;padding:0 3px}"""
open(os.path.join(d, sys.argv[1] + ".html"), "w").write(f"<html><head><meta charset='utf-8'><style>{css}</style></head><body>{markdown.markdown(md, extensions=['tables'])}</body></html>")
