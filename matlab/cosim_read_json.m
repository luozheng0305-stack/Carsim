function value = cosim_read_json(path)
%COSIM_READ_JSON  Read a JSON file written by COSIM_WRITE_JSON or by the MCP layer.
%
%   value = COSIM_READ_JSON(path) returns the decoded struct/array. An empty
%   value is returned when the file does not exist.
%
%   See also COSIM_WRITE_JSON.

value = [];
if exist(path, 'file') ~= 2
    return;
end
txt = fileread(path);
if isempty(txt)
    return;
end
value = jsondecode(txt);
end
