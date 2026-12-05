// Sends visitors of the old address to the new one, carrying saved progress across once.
(function () {
  var OLD = "math.olympiad.apps.vighneshrege.com", NEW = "math.olympiad.vighneshrege.com", PREFIX = "olympiad-tutor:";
  try {
    if (location.hostname === OLD) {
      // Redirect only once the new address answers (so offline use of the old one keeps working).
      fetch("https://" + NEW + "/?probe=" + Date.now(), { mode: "no-cors", cache: "no-store" }).then(function () {
        var data = {}, n = 0;
        try {
          for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k.indexOf(PREFIX) === 0) { data[k] = localStorage.getItem(k); n++; }
          }
        } catch (e) {}
        location.replace("https://" + NEW + location.pathname + location.search +
          (n ? "#carry=" + encodeURIComponent(JSON.stringify(data)) : location.hash));
      }).catch(function () {});
    } else if (location.hostname === NEW && location.hash.indexOf("#carry=") === 0) {
      if (document.referrer.indexOf("https://" + OLD + "/") === 0) {
        var got = JSON.parse(decodeURIComponent(location.hash.slice(7)));
        Object.keys(got).forEach(function (k) {
          if (k.indexOf(PREFIX) === 0 && localStorage.getItem(k) === null) localStorage.setItem(k, got[k]);
        });
      }
      history.replaceState(null, "", location.pathname + location.search);
    }
  } catch (e) {}
})();
