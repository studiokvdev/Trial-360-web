@start "" cmd /c "timeout /t 4 >nul & start http://localhost:8000"
@npx --yes serve -l 8000 || python -m http.server 8000
