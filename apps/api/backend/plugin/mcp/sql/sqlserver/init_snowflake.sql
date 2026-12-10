INSERT INTO sys_menu (id, title, name, path, sort, icon, type, perms, status, display, link, remark, parent_id, created_time, updated_time)
VALUES
(2210000000000000016, N'MCP 接入', 'McpAccess', '/mcp', 9, 'mdi:connection', 0, NULL, 1, 1, '', NULL, NULL, SYSDATETIMEOFFSET(), NULL),
(2210000000000000004, N'调用日志', 'AiToolLog', '/mcp/tool-log', 3, 'mdi:history', 1, NULL, 1, 1, '', NULL, 2210000000000000016, SYSDATETIMEOFFSET(), NULL),
(2210000000000000010, N'查询', 'QueryAiToolLog', NULL, 0, NULL, 2, 'mcp:log:list,ai:log:list', 1, 0, '', NULL, 2210000000000000004, SYSDATETIMEOFFSET(), NULL),
(2210000000000000012, N'MCP 查询', 'QueryAiMcpClient', NULL, 13, NULL, 2, 'mcp:client:list,ai:mcp:list', 1, 0, '', NULL, 2220000000000000002, SYSDATETIMEOFFSET(), NULL),
(2210000000000000013, N'MCP 开通', 'AddAiMcpClient', NULL, 14, NULL, 2, 'mcp:client:add,ai:mcp:add', 1, 0, '', NULL, 2220000000000000002, SYSDATETIMEOFFSET(), NULL),
(2210000000000000014, N'MCP 修改', 'EditAiMcpClient', NULL, 15, NULL, 2, 'mcp:client:edit,ai:mcp:edit', 1, 0, '', NULL, 2220000000000000002, SYSDATETIMEOFFSET(), NULL),
(2210000000000000015, N'MCP 撤销', 'DeleteAiMcpClient', NULL, 16, NULL, 2, 'mcp:client:del,ai:mcp:del', 1, 0, '', NULL, 2220000000000000002, SYSDATETIMEOFFSET(), NULL);
