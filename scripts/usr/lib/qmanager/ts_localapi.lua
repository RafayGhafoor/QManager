-- ts_localapi.lua - HTTP over tailscaled's unix socket for boxes whose curl
-- lacks --unix-socket (e.g. OpenWrt 21.02's curl 7.83 build). Needs LuCI's nixio.
-- Usage: lua ts_localapi.lua <METHOD> <localapi path> [json body] [socket]
-- Prints the HTTP status code on line 1 (000 = no daemon), then the body.
local nixio = require "nixio"
local method, path, body = arg[1], arg[2], arg[3] or ""
local sock = arg[4] or "/var/run/tailscale/tailscaled.sock"
local s = nixio.socket("unix", "stream")
if not s or not s:connect(sock) then io.write("000\n") os.exit(1) end
s:setopt("socket", "rcvtimeo", 5)
local req = method .. " /localapi/v0/" .. path .. " HTTP/1.0\r\n" ..
  "Host: local-tailscaled.sock\r\nContent-Type: application/json\r\n" ..
  "Content-Length: " .. #body .. "\r\nConnection: close\r\n\r\n" .. body
local off = 1
while off <= #req do
  local n = s:send(req:sub(off))
  if not n or n <= 0 then break end
  off = off + n
end
local parts = {}
while true do
  local d = s:recv(8192)
  if not d or #d == 0 then break end
  parts[#parts + 1] = d
end
s:close()
local resp = table.concat(parts)
local code = resp:match("^HTTP/%d%.%d (%d%d%d)") or "000"
local b = resp:match("\r\n\r\n(.*)$") or ""
io.write(code, "\n", b)
