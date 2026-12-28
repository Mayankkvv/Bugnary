#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <vector>
using namespace std;

int tick(vector<int>& calls, int n) {
    calls[0] += 1;
    return n;
}

int main() {
    vector<int> calls{0}, a{5, 8};
    swap(a[tick(calls, 0)], a[tick(calls, 1)]);
    int x = tick(calls, 1) ? min(tick(calls, 3), abs(tick(calls, -7))) : a[9];
    int y = x < 0 ? tick(calls, 0) : max(a[0], tick(calls, 2));
    swap(x, y);
    cout << x << ' ' << y << ' ' << calls[0] << '\n';
}
