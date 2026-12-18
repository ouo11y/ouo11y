package ouoposthogreceiver // import "github.com/ouo11y/ouo11y/collector/receiver/ouoposthogreceiver"

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// element is what the bridge keeps of one element of an autocaptured click:
// never its text, its classes or its other attribute values (spec section 9).
type element struct {
	tag  string
	id   string // id, accessibility identifier, testID or ph-label
	role string
	nth  int // nth-of-type, 0 when not sent
}

// elements reads the clicked element and its ancestors, innermost first, from
// $elements_chain or from the older $elements array.
func (p props) elements() []element {
	if chain := p.str("$elements_chain"); chain != "" {
		return parseChain(chain)
	}
	var out []element
	for _, raw := range items(p["$elements"], maxElements) {
		m, _ := fields(raw)
		e := element{tag: cleanTag(m.str("tag_name")), role: m.str("attr__role")}
		e.nth, _ = strconv.Atoi(m.str("nth_of_type"))
		for _, k := range []string{"attr__ph-label", "attr__testID", "attr_id", "attr__id"} {
			e.id = firstString(e.id, m.str(k))
		}
		out = append(out, e)
	}
	return out
}

// chainScanner finds the attributes of an $elements_chain: `name="value"`, the
// first one after a ":". A class can hold a ":" of its own (`hover:flex`), and so
// can the name of an HTML attribute (`attr__@click.prevent`, `attr__x-on:click`),
// so every ":" may start one. It remembers where the last look ended, or a
// chain of nothing but ":attr_" would be read again from each of them.
type chainScanner struct {
	s        string
	stop     int  // the first `"`, "=" or space at or after the last look
	unclosed bool // the value at stop has no end, and so has no later one
}

// attr reads the attribute at i; end is 0 when there is none.
func (c *chainScanner) attr(i int) (name, value string, end int) {
	if c.stop < i {
		c.stop = len(c.s)
		if n := strings.IndexAny(c.s[i:], "\"= \t\n\f\r"); n >= 0 {
			c.stop = i + n
		}
	}
	if c.unclosed || !strings.HasPrefix(c.s[c.stop:], `="`) {
		return "", "", 0
	}
	const plain = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
	name = c.s[i:c.stop]
	if name == "" || !strings.HasPrefix(name, "attr_") && strings.TrimLeft(name, plain) != "" {
		return "", "", 0
	}
	start := c.stop + 2
	for j := start; j < len(c.s); j++ {
		switch c.s[j] {
		case '\\':
			j++
		case '"':
			return name, c.s[start:j], j + 1
		}
	}
	c.unclosed = true
	return "", "", 0
}

// parseChain reads PostHog's $elements_chain: `tag.class.class:name="value"name="value"`
// for each element, joined with ";", with `\"` for a quote in a value. The SDKs do
// not escape a backslash, so a value that ends in one cannot be told from what
// follows: the rest of such a chain is left out, or typed text could pass for a
// tag. It takes time in proportion to the chain, whatever is in it.
func parseChain(s string) (out []element) {
	c := &chainScanner{s: s, stop: -1}
	for i := 0; i < len(s) && len(out) < maxElements; i++ {
		// The tag and the classes end at ";" or at the first attribute.
		start := i
		for ; i < len(s) && s[i] != ';'; i++ {
			if s[i] == ':' {
				if _, _, end := c.attr(i + 1); end > 0 {
					break
				}
			}
		}
		tag := s[start:i]
		if i := strings.IndexAny(tag, `.:"`); i >= 0 {
			tag = tag[:i]
		}
		e := element{tag: cleanTag(tag)}
		for i < len(s) {
			at := i
			if s[i] == ':' {
				at++
			}
			name, value, end := c.attr(at)
			if end == 0 {
				break
			}
			i = end
			switch name {
			case "attr_id", "attr__id", "attr__testID", "attr__ph-label":
				e.id = firstString(e.id, strings.ReplaceAll(value, `\"`, `"`))
			case "attr__role":
				e.role = value
			case "nth-of-type":
				e.nth, _ = strconv.Atoi(value)
			}
		}
		out = append(out, e)
		if i < len(s) && s[i] != ';' {
			break
		}
	}
	return out
}

func cleanTag(s string) string { return truncate(strings.TrimSpace(s), 128) }

var (
	actionableTags  = []string{"a", "button", "input", "select", "textarea", "label", "summary"}
	actionableRoles = []string{"button", "link", "menuitem", "tab", "checkbox", "switch", "option"}
	usableIDRe      = regexp.MustCompile(`^[A-Za-z_][\w-]{0,63}$`)
	longDigitsRe    = regexp.MustCompile(`\d{6}`)
)

// clickTarget drops the elements inside the one a user clicks on purpose, as
// the browser SDK does (signals/clicks.ts): a click on an icon is a click on
// its button.
func clickTarget(els []element) []element {
	for i, e := range els {
		if slices.Contains(actionableTags, e.tag) || slices.Contains(actionableRoles, e.role) {
			return els[i:]
		}
	}
	return els
}

func usableID(id string) bool { return usableIDRe.MatchString(id) && !longDigitsRe.MatchString(id) }

// cssSelector follows the browser SDK's selector (core/selector.ts): tag names,
// ids and nth-of-type. The chain does not say whether a first-of-type element
// has twins, so ":nth-of-type(1)" is left out.
func cssSelector(els []element) string {
	var parts []string
	for _, e := range els[:min(len(els), 6)] {
		part := e.tag
		stop := e.tag == "html" || e.tag == "body"
		if !stop && usableID(e.id) {
			part, stop = e.tag+"#"+e.id, true
		} else if !stop && e.nth > 1 {
			part += ":nth-of-type(" + strconv.Itoa(e.nth) + ")"
		}
		parts = append(parts, part)
		if stop {
			break
		}
	}
	slices.Reverse(parts)
	return strings.Join(parts, " > ")
}

// cleanSelector takes the class names and unusable ids out of a selector
// web-vitals made (`html>body>div.card`).
func cleanSelector(s string) string {
	parts := strings.Split(truncate(s, 4<<10), ">")
	for i, p := range parts {
		tag, id, _ := strings.Cut(strings.TrimSpace(p), "#")
		tag, _, _ = strings.Cut(tag, ".")
		id, _, _ = strings.Cut(id, ".")
		if usableID(id) {
			tag += "#" + id
		}
		parts[i] = tag
	}
	return truncate(strings.Join(parts, " > "), 1024)
}

var (
	urlUserRe   = regexp.MustCompile(`(?i)^([a-z][a-z\d+.-]*:)?//[^/@]*@`)
	urlInTextRe = regexp.MustCompile(`(?i)\b(?:https?|wss?|file|blob|[a-z-]+-extension)://[^\s()<>"']+`)
	lineColRe   = regexp.MustCompile(`(?::\d+){1,2}$`)
)

// maxURLBytes is more than browsers and servers take in practice.
const maxURLBytes = 16 << 10

// sanitizeURL applies the browser SDK's default rules (core/url.ts):
// credentials and query values become REDACTED, the fragment is dropped.
func sanitizeURL(s string) string {
	s, _, _ = strings.Cut(truncate(s, maxURLBytes), "#")
	s, query, hasQuery := strings.Cut(s, "?")
	s = urlUserRe.ReplaceAllString(s, "${1}//REDACTED:REDACTED@")
	if hasQuery {
		pairs := strings.Split(query, "&")
		for i, p := range pairs {
			if k, _, ok := strings.Cut(p, "="); ok {
				pairs[i] = k + "=REDACTED"
			}
		}
		s += "?" + strings.Join(pairs, "&")
	}
	return s
}

// sanitizeStack sanitises every URL in a stack text and keeps the :line:column.
func sanitizeStack(s string) string {
	return urlInTextRe.ReplaceAllStringFunc(s, func(u string) string {
		pos := lineColRe.FindString(u)
		return sanitizeURL(strings.TrimSuffix(u, pos)) + pos
	})
}
