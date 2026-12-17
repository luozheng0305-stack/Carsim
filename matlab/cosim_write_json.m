function cosim_write_json(path, value)
%COSIM_WRITE_JSON  Write a MATLAB value to a UTF-8 JSON file (no BOM).
%
%   COSIM_WRITE_JSON(path, value) serialises VALUE with jsonencode and writes
%   it to PATH. jsonencode exists since R2016b, which keeps the helper usable
%   on every MATLAB release that supports the CarSim interface.
%
%   See also COSIM_READ_JSON.

txt = jsonencode(value);
fid = fopen(path, 'w', 'n', 'UTF-8');
if fid < 0
    error('cosim_write_json:open', 'cannot write %s', path);
end
cleanup = onCleanup(@() fclose(fid));
fprintf(fid, '%s', txt);
end
