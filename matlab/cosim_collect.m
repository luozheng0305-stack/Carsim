function res = cosim_collect(cfg)
%COSIM_COLLECT  Read the CarSim result of a co-simulation run.
%
%   res = COSIM_COLLECT(cfg) parses the CSV that the CarSim solver writes next
%   to its ERD file (Results\LastRun.csv) and returns the channel table plus
%   the run evidence taken from Results\LastRun_log.txt.
%
%   cfg fields:
%       resultsDir    <jobDir>\Results          folder with LastRun.*
%       csvPath       ''                        explicit CSV path (wins)
%       logPath       ''                        explicit log path (wins)
%       samples       {channel names}           channels to sample (last row)
%       maxPreviewRows 5                        rows copied into res.preview
%
%   Returned struct:
%       ok, csvPath, logPath, rows, channels (count), channelNames (cellstr),
%       t0, t1, sampleValues (struct), preview (rows x min(channels,6)),
%       stoppedAtText, rtime, warnings
%
%   The CSV has one header line with the channel names and one row per output
%   interval; the co-simulation path produces the same file as a batch run, so
%   a single reader serves both.
%
%   See also COSIM_RUN, COSIM_RUN_WORKER.

res = struct();
res.ok = false;
res.csvPath = '';
res.logPath = '';
res.rows = 0;
res.channels = 0;
res.channelNames = {};
res.t0 = NaN;
res.t1 = NaN;
res.sampleValues = struct();
res.preview = [];
res.stoppedAtText = '';
res.rtime = NaN;
res.warnings = {};

if nargin < 1 || isempty(cfg)
    cfg = struct();
end
if ~isfield(cfg, 'resultsDir') || isempty(cfg.resultsDir)
    cfg.resultsDir = '';
end
if ~isfield(cfg, 'csvPath') || isempty(cfg.csvPath)
    cfg.csvPath = fullfile(cfg.resultsDir, 'LastRun.csv');
end
if ~isfield(cfg, 'logPath') || isempty(cfg.logPath)
    cfg.logPath = fullfile(cfg.resultsDir, 'LastRun_log.txt');
end
if ~isfield(cfg, 'samples') || isempty(cfg.samples)
    cfg.samples = {'Time', 'Vx', 'Vy', 'AVz', 'Ay', 'Steer_SW'};
end
if ~isfield(cfg, 'maxPreviewRows') || isempty(cfg.maxPreviewRows)
    cfg.maxPreviewRows = 5;
end

res.csvPath = cfg.csvPath;
res.logPath = cfg.logPath;

if exist(cfg.csvPath, 'file') ~= 2
    res.warnings{end + 1} = sprintf('result CSV not found: %s', cfg.csvPath);
    res = local_read_log(res);
    return;
end

%% 1. Header
fid = fopen(cfg.csvPath, 'r');
if fid < 0
    res.warnings{end + 1} = sprintf('cannot open %s', cfg.csvPath);
    return;
end
header = fgetl(fid);
fclose(fid);
if ~ischar(header) || isempty(header)
    res.warnings{end + 1} = 'result CSV is empty';
    return;
end
names = strtrim(strsplit(header, ','));
res.channelNames = names;
res.channels = numel(names);

%% 2. Data
fid = fopen(cfg.csvPath, 'r');
fgetl(fid);
fmt = repmat('%f', 1, numel(names));
data = textscan(fid, fmt, 'Delimiter', ',', 'CollectOutput', true);
fclose(fid);
if isempty(data) || isempty(data{1})
    res.warnings{end + 1} = 'result CSV has no data rows';
    return;
end
M = data{1};
res.rows = size(M, 1);
res.t0 = M(1, 1);
res.t1 = M(end, 1);

%% 3. Samples of the requested channels (last row)
values = struct();
for k = 1:numel(cfg.samples)
    idx = find(strcmp(names, cfg.samples{k}), 1, 'first');
    if isempty(idx)
        res.warnings{end + 1} = sprintf('channel %s not present in the result', cfg.samples{k});
        continue;
    end
    values.(cfg.samples{k}) = M(end, idx);
end
res.sampleValues = values;

%% 4. Preview
nCols = min(numel(names), 6);
res.preview = M(1:min(cfg.maxPreviewRows, res.rows), 1:nCols);

res = local_read_log(res);
res.ok = true;
end

% ---------------------------------------------------------------------------
function res = local_read_log(res)
if exist(res.logPath, 'file') ~= 2
    res.warnings{end + 1} = sprintf('CarSim log not found: %s', res.logPath);
    return;
end
txt = fileread(res.logPath);
tok = regexp(txt, 'Run stopped at t = ([0-9eE\+\-\.]+)', 'tokens', 'once');
if ~isempty(tok)
    res.stoppedAtText = tok{1};
end
tok = regexp(txt, 'RTIME = ([0-9eE\+\-\.]+)', 'tokens', 'once');
if ~isempty(tok)
    res.rtime = str2double(tok{1});
end
end
