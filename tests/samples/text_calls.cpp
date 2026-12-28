#include <iostream>
#include <string>
using namespace std;

char change(char& c, const char& replacement) {
    c = replacement;
    return c;
}

string reverseWord(string s) {
    if (s.empty()) return "";
    char last = s.back();
    s.pop_back();
    return last + reverseWord(s);
}

void append(string& out, const string& source, char suffix) {
    out += source;
    out.push_back(suffix);
}

int main() {
    string a = "cat", b = ">";
    char c = change(a[0], 'b');
    append(b, a, '!');
    string result = reverseWord(b);
    result += ' ';
    result += result;
    result.back() = '\n';
    cout << c << ' ' << result;
}
