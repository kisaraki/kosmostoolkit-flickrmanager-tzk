// Keep the floating panel independent of the library, login and background jobs.
if (location.hash === "#quick-upload") void import("./quickPanel");
else void import("./main");
