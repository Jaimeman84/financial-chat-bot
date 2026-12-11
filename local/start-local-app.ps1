# Starts the Financial Chatbot on LM Studio at http://127.0.0.1:3001
#
# Run it in its own terminal, from anywhere:
#   powershell -ExecutionPolicy Bypass -File local\start-local-app.ps1
#
# These variables override the root .env for this terminal only, so the same
# repo can also run the Claude version on port 3000 at the same time.

$env:LLM_PROVIDER      = "openai"                     # LM Studio speaks the OpenAI API
$env:OPENAI_BASE_URL   = "http://127.0.0.1:1234/v1"   # LM Studio server
$env:OPENAI_API_KEY    = "lm-studio"                  # any value works
$env:LLM_MODEL         = "llama-3.2-3b-instruct"      # the model id shown in LM Studio
$env:LLM_CONTEXT_LIMIT = "8192"                       # context length loaded in LM Studio
$env:NEXT_DIST_DIR     = ".next-local"                # own build folder, so it never clashes with port 3000

Set-Location (Join-Path $PSScriptRoot "..")
npx next dev -p 3001
