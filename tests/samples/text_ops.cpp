#include <iostream>
#include <string>
using namespace std;

int tick(int n) {
    cout << n;
    return n;
}

int main() {
    string s(2, 'a');
    s[tick(1)] = 'b';
    string copy = s + "c";
    s = "x";
    string& alias = s;
    alias = copy;
    for (char& c : alias) c += 1;
    char first = s[0];
    const char& r = first;
    bool ordered = s > copy && copy < s && s != "abc" && s == "bcd";
    cout << r << ' ' << ordered << ' ' << alias.size() << '\n';
}
